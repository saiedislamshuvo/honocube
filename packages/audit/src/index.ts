/**
 * @honocube/audit — activity logging and mutation audit trail.
 *
 * Port-first: persistence is a store you choose (memory, Drizzle, or your
 * own). The kernel imposes no schema — see `./schema/*` for the optional
 * table factories. (RFC 0002 §3.1, RFC 0003 Phase 3.1.)
 */

export { createMemoryAuditLogStore } from "./store.js";
export type { AuditLogStore } from "./store.js";
export { createAuditFeature } from "./feature.js";
export type { AuditFeatureOptions } from "./feature.js";

// Contract types re-exported for convenience (one definition: contracts).
export type {
  AuditEntry,
  AuditAction,
  AuditFieldDiff,
  AuditQueryFilter,
  AuditManager,
  AuditManagerOptions,
  Feature,
  FeatureContext,
} from "@honocube/contracts";
