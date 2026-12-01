/**
 * Multi-Tenant Domain Routing & Verification Types for HonoCube.
 *
 * Re-export shim — the single definitions live in `@honocube/contracts`
 * (RFC 0003 Phase 2.1).
 */

export type {
  DomainType,
  DomainStatus,
  SslStatus,
  DnsRecordInstruction,
  DomainMapping,
  DomainManagerOptions,
  DomainResolution,
  DomainManager,
} from "@honocube/contracts";

export {
  isValidDomain,
  formatDomainUrl,
} from "@honocube/contracts";
