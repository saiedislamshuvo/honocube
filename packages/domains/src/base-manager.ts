/**
 * Custom Domain & Subdomain Routing Engine for Multi-Tenant Workspaces (Issue #150).
 * Manages tenant-to-domain mappings, host resolution, DNS record instructions,
 * domain ownership verification, and SSL status tracking.
 *
 * P0.1 / C1 hardening: a normalized domain can be registered exactly
 * once across all tenants (re-registration is a 409 conflict, never an
 * overwrite); `type` is derived server-side — `subdomain` only for a
 * single label under the root domain, everything else is a custom
 * domain that stays `pending` until DNS proof; verification tokens are
 * crypto-random (>=128-bit); listing without a tenant returns nothing.
 */

// Domain contracts and helpers live in @honocube/contracts (RFC 0003 Phase
// 2.1); re-exported so the public @honocube/api surface is unchanged.
import { DomainError } from "@honocube/contracts";
import { tagMemoryStore } from "@honocube/contracts";
import type {
  DomainType,
  DomainStatus,
  SslStatus,
  DnsRecordInstruction,
  DomainMapping,
  DomainManagerOptions,
  DomainResolution,
  DomainManager,
  RegisterDomainInput,
} from "@honocube/contracts";
import { normalizeDomain, normalizeHost, singleLabelUnderRoot, isUnderRoot } from "./normalize.js";

export type {
  DomainType,
  DomainStatus,
  SslStatus,
  DnsRecordInstruction,
  DomainMapping,
  DomainManagerOptions,
  DomainResolution,
  DomainManager,
  RegisterDomainInput,
} from "@honocube/contracts";
export { DomainError } from "@honocube/contracts";


export const DEFAULT_RESERVED_SUBDOMAINS = [
  "www",
  "api",
  "admin",
  "app",
  "dashboard",
  "mail",
  "static",
  "assets",
  "auth",
  "login",
  "billing",
  "status",
  "docs",
  "support",
];

/** Crypto-random hex; fails closed when Web Crypto is unavailable. */
function randomHex(bytes: number): string {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj?.getRandomValues) {
    throw new Error("Web Crypto (crypto.getRandomValues) is required to mint domain verification tokens.");
  }
  const buf = new Uint8Array(bytes);
  cryptoObj.getRandomValues(buf);
  return Array.from(buf).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Creates an instance of the DomainManager for resolving tenants from request hosts
 * and managing domain verification.
 */
export function createDomainManager(options: DomainManagerOptions = {}): DomainManager {
  // A single-label root ("localhost") is a legitimate development root
  // even though it cannot itself be registered as a tenant domain.
  const rawRoot = (options.rootDomain || "honocube.app").trim().toLowerCase().replace(/\.$/, "");
  const rootDomain = rawRoot.includes(".") ? normalizeDomain(rawRoot) : rawRoot;
  const cnameTarget = options.cnameTarget || `cname.${rootDomain}`;
  const reserved = new Set(
    (options.reservedSubdomains || DEFAULT_RESERVED_SUBDOMAINS).map((s) => s.toLowerCase())
  );

  // Keyed by normalized domain and by id (same mapping object).
  const domains = new Map<string, DomainMapping>();

  const indexMapping = (mapping: DomainMapping) => {
    domains.set(mapping.domain, mapping);
    domains.set(mapping.id, mapping);
  };

  // Load initial mappings if provided. Operator/store data is trusted
  // for type/status, but the uniqueness invariant is not negotiable:
  // duplicate normalized domains fail loudly at boot instead of silently
  // picking a winner (dedupe legacy rows before upgrading).
  if (options.initialDomains) {
    for (const d of options.initialDomains) {
      const domain = normalizeDomain(d.domain);
      const existing = domains.get(domain);
      if (existing && existing.id !== d.id) {
        throw new DomainError(
          "DOMAIN_CONFLICT",
          `Duplicate domain '${domain}' in initial mappings (ids '${existing.id}' and '${d.id}'). Dedupe domain rows before starting.`
        );
      }
      indexMapping({ ...d, domain });
    }
  }

  const isReservedSubdomain = (subdomain: string): boolean => {
    return reserved.has(subdomain.toLowerCase());
  };

  const extractSubdomain = (rawHost: string): string | null => {
    const host = normalizeHost(rawHost);
    if (!host) return null;
    const underRoot = singleLabelUnderRoot(host, rootDomain);
    if (underRoot) return underRoot;
    // Development convenience only: informational extraction for
    // *.localhost. It never derives an active subdomain mapping —
    // registration type comes from singleLabelUnderRoot alone.
    if (host.endsWith(".localhost")) {
      const label = host.slice(0, -".localhost".length);
      return label && !label.includes(".") ? label : null;
    }
    return null;
  };

  const generateDnsRecords = (
    domain: string,
    type: DomainType,
    token: string
  ): DnsRecordInstruction[] => {
    if (type === "subdomain") {
      return [
        {
          type: "CNAME",
          name: domain,
          value: cnameTarget,
          status: "valid",
          description: "System managed tenant subdomain.",
        },
      ];
    }

    return [
      {
        type: "CNAME",
        name: domain,
        value: cnameTarget,
        status: "pending",
        description: "Routes HTTP/HTTPS traffic to HonoCube edge proxy.",
      },
      {
        type: "TXT",
        name: `_honocube-challenge.${domain}`,
        value: token,
        status: "pending",
        description: "Validates domain ownership for SSL certificate issuance.",
      },
    ];
  };

  const registerDomain = (params: RegisterDomainInput): DomainMapping => {
    if (params.tenantId === undefined || params.tenantId === null || params.tenantId === "") {
      throw new DomainError("DOMAIN_INVALID", "tenantId is required to register a domain.");
    }
    // Any client-supplied `type`/`status` is ignored by construction:
    // the input type does not carry them and derivation below is the
    // only path to activation.
    const domain = normalizeDomain(params.domain);

    if (domain === rootDomain || domain === `www.${rootDomain}`) {
      throw new DomainError("DOMAIN_RESERVED", `Domain '${domain}' is the platform root and cannot be registered to a tenant.`);
    }

    const subdomainLabel = singleLabelUnderRoot(domain, rootDomain);
    if (!subdomainLabel && isUnderRoot(domain, rootDomain)) {
      // Nested names under our own root can never prove DNS ownership
      // to us; only single-label subdomains are allocatable.
      throw new DomainError(
        "DOMAIN_INVALID",
        `Domain '${domain}' is nested under '${rootDomain}'; only a single-label subdomain of the root can be registered.`
      );
    }
    if (subdomainLabel && isReservedSubdomain(subdomainLabel)) {
      throw new DomainError("DOMAIN_RESERVED", `Subdomain '${subdomainLabel}' is reserved and cannot be allocated.`);
    }

    const existing = domains.get(domain);
    if (existing) {
      throw new DomainError(
        "DOMAIN_CONFLICT",
        `Domain '${domain}' is already registered.`
      );
    }

    const domainType: DomainType = subdomainLabel ? "subdomain" : "custom_domain";
    const id = `dom_${randomHex(16)}`;
    // 256-bit crypto-random ownership token.
    const verificationToken = `honocube-verify-${randomHex(32)}`;
    const now = new Date().toISOString();

    const isSubdomain = domainType === "subdomain";
    const initialStatus: DomainStatus = isSubdomain ? "active" : "pending";
    const initialSsl: SslStatus = isSubdomain ? "active" : "provisioning";

    // If this is set to primary, demote any existing primary for this tenant
    if (params.isPrimary) {
      for (const mapping of domains.values()) {
        if (String(mapping.tenantId) === String(params.tenantId) && mapping.isPrimary) {
          mapping.isPrimary = false;
        }
      }
    }

    const mapping: DomainMapping = {
      id,
      tenantId: params.tenantId,
      domain,
      type: domainType,
      status: initialStatus,
      isPrimary: Boolean(params.isPrimary),
      verificationToken,
      dnsRecords: generateDnsRecords(domain, domainType, verificationToken),
      sslStatus: initialSsl,
      verifiedAt: isSubdomain ? now : undefined,
      createdAt: now,
      updatedAt: now,
    };

    indexMapping(mapping);
    return mapping;
  };

  const getDomain = (domainOrId: string): DomainMapping | undefined => {
    if (!domainOrId) return undefined;
    const byId = domains.get(domainOrId);
    if (byId && byId.id === domainOrId) return byId;
    const host = normalizeHost(domainOrId);
    return host ? domains.get(host) : undefined;
  };

  const listDomains = (tenantId?: string | number): DomainMapping[] => {
    // Never all-tenants: an unresolved tenant lists nothing.
    if (tenantId === undefined || tenantId === null || tenantId === "") return [];
    const seen = new Set<string>();
    const results: DomainMapping[] = [];

    for (const mapping of domains.values()) {
      if (seen.has(mapping.id)) continue;
      seen.add(mapping.id);
      if (String(mapping.tenantId) === String(tenantId)) {
        results.push(mapping);
      }
    }

    return results.sort((a, b) => (b.isPrimary ? 1 : 0) - (a.isPrimary ? 1 : 0));
  };

  const ownedMapping = (domainOrId: string, tenantId?: string | number): DomainMapping | undefined => {
    const mapping = getDomain(domainOrId);
    if (!mapping) return undefined;
    if (tenantId !== undefined && String(mapping.tenantId) !== String(tenantId)) return undefined;
    return mapping;
  };

  const verifyDomain = async (
    domainOrId: string,
    tenantId?: string | number
  ): Promise<{ verified: boolean; mapping: DomainMapping; error?: string }> => {
    const mapping = ownedMapping(domainOrId, tenantId);
    if (!mapping) {
      throw new DomainError("DOMAIN_NOT_FOUND", `Domain '${domainOrId}' not found.`);
    }

    if (mapping.type === "subdomain" || mapping.status === "active") {
      mapping.status = "active";
      mapping.sslStatus = "active";
      mapping.verifiedAt = mapping.verifiedAt || new Date().toISOString();
      return { verified: true, mapping };
    }

    let verified = false;
    let error: string | undefined;

    if (options.verifyDns) {
      const res = await options.verifyDns(mapping.domain, mapping.verificationToken, mapping.type);
      verified = res.verified;
      error = res.error;
    } else {
      // Honest default: with no DNS provider configured, nothing was checked,
      // so nothing is claimed. The mapping stays "pending".
      return {
        verified: false,
        mapping,
        error:
          "DNS verification requires a provider. Pass createDomainManager({ verifyDns }).",
      };
    }

    const now = new Date().toISOString();
    mapping.updatedAt = now;

    if (verified) {
      mapping.status = "active";
      mapping.sslStatus = "active";
      mapping.verifiedAt = now;
      mapping.error = undefined;
      for (const record of mapping.dnsRecords) {
        record.status = "valid";
      }
    } else {
      mapping.status = "failed";
      mapping.sslStatus = "failed";
      mapping.error = error || "DNS verification records not found. Propagation may take up to 24 hours.";
    }

    indexMapping(mapping);

    return { verified, mapping, error };
  };

  const removeDomain = (domainOrId: string, tenantId?: string | number): boolean => {
    const mapping = ownedMapping(domainOrId, tenantId);
    if (!mapping) return false;

    domains.delete(mapping.domain);
    domains.delete(mapping.id);
    return true;
  };

  const setPrimaryDomain = (
    tenantId: string | number,
    domainOrId: string
  ): DomainMapping | undefined => {
    const target = ownedMapping(domainOrId, tenantId);
    if (!target) return undefined;

    for (const mapping of listDomains(tenantId)) {
      mapping.isPrimary = mapping.id === target.id;
      indexMapping(mapping);
    }

    return target;
  };

  const resolveTenantFromHost = async (rawHost: string): Promise<DomainResolution> => {
    const cleanHost = normalizeHost(rawHost ?? "");
    if (!cleanHost) {
      return { tenantId: null, type: "unknown", domain: "" };
    }

    // 1. Exact match on a registered, verified/active mapping. Pending
    // custom domains never resolve to a tenant.
    const existing = domains.get(cleanHost);
    if (existing && (existing.status === "active" || existing.status === "verified")) {
      return {
        tenantId: existing.tenantId,
        type: existing.type,
        domain: cleanHost,
        subdomain: extractSubdomain(cleanHost) || undefined,
        mapping: existing,
      };
    }

    // 2. Root domain itself (and its www alias / reserved labels).
    const subdomain = extractSubdomain(cleanHost);
    if (
      cleanHost === rootDomain ||
      cleanHost === `www.${rootDomain}` ||
      (subdomain && isReservedSubdomain(subdomain))
    ) {
      return {
        tenantId: null,
        type: "root",
        domain: cleanHost,
        subdomain: subdomain || undefined,
      };
    }

    // 3. Unregistered subdomain of the root: not a tenant authority.
    if (subdomain) {
      return { tenantId: null, type: "subdomain", domain: cleanHost, subdomain };
    }

    // 4. Custom domain not found or not yet verified. The pending
    // mapping is deliberately not attached: resolution answers tenant
    // identity only, never another tenant's verification token.
    return { tenantId: null, type: "custom_domain", domain: cleanHost };
  };

  const updateDomain = (mapping: DomainMapping): DomainMapping | undefined => {
    const existing = domains.get(mapping.id);
    if (!existing || existing.id !== mapping.id) return undefined;
    if (existing.domain !== normalizeDomain(mapping.domain)) return undefined;
    if (String(existing.tenantId) !== String(mapping.tenantId)) return undefined;
    const updated = { ...mapping, domain: existing.domain, tenantId: existing.tenantId, updatedAt: new Date().toISOString() };
    indexMapping(updated);
    return updated;
  };

  const approveHost = (rawHost: string): boolean => {
    const host = normalizeHost(rawHost ?? "");
    if (!host) return false;
    const mapping = domains.get(host);
    return Boolean(mapping && mapping.domain === host && mapping.status !== "failed");
  };

  const clear = () => {
    domains.clear();
  };

  return tagMemoryStore({
    registerDomain,
    getDomain,
    listDomains,
    verifyDomain,
    removeDomain,
    setPrimaryDomain,
    updateDomain,
    approveHost,
    resolveTenantFromHost,
    extractSubdomain,
    isReservedSubdomain,
    clear,
  }, "domains.manager");
}
