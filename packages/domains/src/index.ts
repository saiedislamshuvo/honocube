/**
 * @honocube/domains — multi-tenant domain routing and honest DNS
 * verification. (RFC 0002 §3.1, RFC 0003 Phase 3.9.)
 */

export { createDomainsFeature } from "./feature.js";
export type { DomainsFeatureOptions } from "./feature.js";
export { createDomainManager, DEFAULT_RESERVED_SUBDOMAINS } from "./manager.js";

export type {
  DomainType,
  DomainStatus,
  SslStatus,
  DnsRecordInstruction,
  DomainMapping,
  DnsProviderPort,
  DomainManagerOptions,
  DomainResolution,
  DomainManager,
  Feature,
  FeatureContext,
} from "@honocube/contracts";

export { isValidDomain, formatDomainUrl } from "@honocube/contracts";
