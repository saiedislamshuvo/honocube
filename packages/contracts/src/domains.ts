/**
 * Multi-tenant domain routing contracts and pure domain helpers.
 * The manager implementation lives in `@honocube/api`.
 */

export type DomainType = "subdomain" | "custom_domain";
export type DomainStatus = "pending" | "verified" | "active" | "failed";
export type SslStatus = "provisioning" | "active" | "failed" | "expired";

export interface DnsRecordInstruction {
  type: "CNAME" | "TXT" | "A";
  name: string;
  value: string;
  status: "valid" | "pending" | "missing";
  description?: string;
}

export interface DomainMapping {
  id: string;
  tenantId: string | number;
  domain: string; // e.g. "acme.honocube.app" or "portal.acme.com"
  type: DomainType;
  status: DomainStatus;
  isPrimary: boolean;
  verificationToken: string;
  dnsRecords: DnsRecordInstruction[];
  sslStatus: SslStatus;
  verifiedAt?: string;
  /** Host adapter that provisioned routing/SSL (e.g. "cloudflare", "vps"). */
  hostProvider?: string;
  /** Provider-side id (e.g. Cloudflare custom hostname id). Never a secret. */
  hostId?: string;
  /** Last host-adapter status, mirrored for UI/API display. */
  hostStatus?: DomainHostStatus;
  createdAt: string;
  updatedAt: string;
  error?: string;
}

/**
 * Port for verifying domain ownership against real DNS. Honocube never
 * simulates verification — without a provider, `verifyDomain` refuses
 * honestly (RFC 0003 Phase 1.8).
 */
export type DomainHostStatus = "pending" | "active" | "failed";

/** Result every host adapter returns; Honocube mirrors it onto the mapping. */
export interface DomainHostResult {
  status: DomainHostStatus;
  providerId?: string;
  sslStatus?: SslStatus;
  dnsRecords?: DnsRecordInstruction[];
  error?: string;
}

/**
 * Host adapter contract — one shape for Cloudflare for SaaS, a generic
 * VPS reverse proxy (Nginx/Dokploy-Traefik/Caddy), or a developer's own
 * host. Honocube owns the tenant mapping and approval; the adapter owns
 * routing/SSL provisioning on that host. `add`/`verify`/`status` must
 * be idempotent for the same mapping; `remove` must tolerate an
 * already-removed host. Adapters never decide tenant membership.
 */
export interface DomainHostAdapter {
  /** Stable provider name stored on the mapping, e.g. "cloudflare". */
  name: string;
  add(mapping: DomainMapping): Promise<DomainHostResult>;
  remove(mapping: DomainMapping): Promise<void>;
  verify(mapping: DomainMapping): Promise<DomainHostResult>;
  status(mapping: DomainMapping): Promise<DomainHostResult>;
}

export type DnsProviderPort = (
  domain: string,
  token: string,
  type: DomainType
) => Promise<{ verified: boolean; error?: string }> | { verified: boolean; error?: string };

/** Input accepted when registering a domain. `type` and `status` are
 * derived server-side (subdomain only for a single label under the root
 * domain; custom domains stay `pending` until DNS proof) and are
 * deliberately not client-settable. */
export interface RegisterDomainInput {
  tenantId: string | number;
  domain: string;
  isPrimary?: boolean;
}

export type DomainErrorCode =
  | "DOMAIN_CONFLICT"
  | "DOMAIN_INVALID"
  | "DOMAIN_RESERVED"
  | "DOMAIN_NOT_FOUND";

/** Registration/lookup failure with a stable code and HTTP status. */
export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly statusCode: number;

  constructor(code: DomainErrorCode, message: string) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.statusCode = code === "DOMAIN_CONFLICT" ? 409 : code === "DOMAIN_NOT_FOUND" ? 404 : 400;
  }
}

export interface DomainManagerOptions {
  rootDomain?: string; // e.g. "honocube.app" or "localhost"
  cnameTarget?: string; // e.g. "cname.honocube.app"
  reservedSubdomains?: string[];
  initialDomains?: DomainMapping[];
  verifyDns?: DnsProviderPort;
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
}

export interface DomainResolution {
  tenantId: string | number | null;
  type: DomainType | "root" | "unknown";
  domain: string;
  subdomain?: string;
  mapping?: DomainMapping;
}

export interface DomainManager {
  /**
   * Registers a domain for a tenant. Throws DomainError
   * `DOMAIN_CONFLICT` (409) when the normalized domain is already
   * registered to any tenant, `DOMAIN_INVALID` / `DOMAIN_RESERVED`
   * (400) for malformed or reserved names.
   */
  registerDomain: (params: RegisterDomainInput) => DomainMapping;
  getDomain: (domainOrId: string) => DomainMapping | undefined;
  /** Domains owned by `tenantId`. No tenant means no domains — never all tenants. */
  listDomains: (tenantId?: string | number) => DomainMapping[];
  /**
   * Verifies DNS ownership. When `tenantId` is given, a mapping owned by
   * another tenant is reported as not found.
   */
  verifyDomain: (
    domainOrId: string,
    tenantId?: string | number
  ) => Promise<{ verified: boolean; mapping: DomainMapping; error?: string }>;
  /** Removes a domain. When `tenantId` is given, other tenants' mappings are untouched. */
  removeDomain: (domainOrId: string, tenantId?: string | number) => boolean;
  setPrimaryDomain: (tenantId: string | number, domainOrId: string) => DomainMapping | undefined;
  /**
   * Persists host-adapter fields/status onto an existing mapping.
   * Domain and tenant identity are immutable: a mismatched update is
   * refused (undefined), never re-homed to another tenant.
   */
  updateDomain: (mapping: DomainMapping) => DomainMapping | undefined;
  /**
   * Reverse-proxy approval (Caddy on-demand TLS ask / Nginx
   * auth_request): true only for a registered domain that is pending,
   * verified or active. Unknown/failed hosts are refused, so a proxy
   * never mints certificates for arbitrary names. Reveals no tenant.
   */
  approveHost: (host: string) => boolean;
  resolveTenantFromHost: (host: string) => Promise<DomainResolution>;
  extractSubdomain: (host: string) => string | null;
  isReservedSubdomain: (subdomain: string) => boolean;
  clear: () => void;
}

/**
 * Validates domain format (e.g. portal.acme.com or acme.app.com).
 */
export function isValidDomain(domain: string): boolean {
  if (!domain || typeof domain !== "string") return false;
  const clean = domain.trim().toLowerCase();
  if (clean.length > 253) return false;
  // Standard domain regex matching alphanumeric subdomains and valid TLD
  const domainPattern = /^(?!-)[a-zA-Z0-9-]{1,63}(?<!-)(\.[a-zA-Z0-9-]{1,63}(?<!-))*(\.[a-zA-Z]{2,})$/;
  return domainPattern.test(clean);
}

/**
 * Formats a clean public HTTPS URL from a domain or subdomain.
 */
export function formatDomainUrl(domain: string, ssl: boolean = true): string {
  if (!domain) return "";
  const clean = domain.trim().replace(/^https?:\/\//, "");
  const protocol = ssl ? "https://" : "http://";
  return `${protocol}${clean}`;
}
