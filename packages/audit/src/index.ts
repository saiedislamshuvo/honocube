/**
 * @honocube/audit — activity logging and mutation audit trail.
 *
 * Port-first: persistence is a store you choose (memory, Drizzle, or your
 * own). The kernel imposes no schema — see `./schema/*` for the optional
 * table factories. (RFC 0002 §3.1, RFC 0003 Phase 3.1.)
 */

export { createMemoryAuditLogStore } from "./store.js";
export type { AuditLogStore } from "./store.js";
export { createAuditPlugin } from "./plugin.js";
export type { AuditPluginOptions } from "./plugin.js";

// Contract types re-exported for convenience (one definition: contracts).
export type {
  AuditEntry,
  AuditAction,
  AuditFieldDiff,
  AuditQueryFilter,
  AuditManager,
  AuditManagerOptions,
  Plugin,
  PluginContext,
} from "@honocube/contracts";
