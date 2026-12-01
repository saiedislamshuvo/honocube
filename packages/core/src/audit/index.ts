// Audit contracts live in @honocube/contracts (RFC 0003 Phase 2.1).
// The manager factory is server runtime — it will be removed from core in
// Phase 2.2 (import it from @honocube/api until then).
export {
  createAuditManager,
} from "@honocube/api";
export type {
  AuditManager,
  AuditManagerOptions,
  AuditQueryFilter,
  AuditEntry,
  AuditFieldDiff,
  AuditAction,
} from "@honocube/contracts";
