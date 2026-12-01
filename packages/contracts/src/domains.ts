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
  createdAt: string;
  updatedAt: string;
  error?: string;
}

/**
 * Port for verifying domain ownership against real DNS. Honocube never
 * simulates verification — without a provider, `verifyDomain` refuses
 * honestly (RFC 0003 Phase 1.8).
 */
export type DnsProviderPort = (
  domain: string,
  token: string,
  type: DomainType
) => Promise<{ verified: boolean; error?: string }> | { verified: boolean; error?: string };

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
  registerDomain: (params: {
    tenantId: string | number;
    domain: string;
    isPrimary?: boolean;
    type?: DomainType;
  }) => DomainMapping;
  getDomain: (domainOrId: string) => DomainMapping | undefined;
  listDomains: (tenantId?: string | number) => DomainMapping[];
  verifyDomain: (
    domainOrId: string
  ) => Promise<{ verified: boolean; mapping: DomainMapping; error?: string }>;
  removeDomain: (domainOrId: string) => boolean;
  setPrimaryDomain: (tenantId: string | number, domainOrId: string) => DomainMapping | undefined;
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
