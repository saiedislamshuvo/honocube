/**
 * @honocube/domains — multi-tenant domain routing and honest DNS
 * verification. (RFC 0002 §3.1, RFC 0003 Phase 3.9.)
 */

export { createDomainsPlugin } from "./plugin.js";
export type { DomainsPluginOptions } from "./plugin.js";
export { createDomainManager, DEFAULT_RESERVED_SUBDOMAINS } from "./base-manager.js";
export {
  createPersistentDomainManager,
  type PersistentDomainManager,
  type PersistentDomainManagerOptions,
} from "./manager.js";
export type { TenantDomainStore } from "./store.js";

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
  Plugin,
  PluginContext,
} from "@honocube/contracts";

export { isValidDomain, formatDomainUrl } from "@honocube/contracts";
