/**
 * Audit trail contracts — the manager implementation lives in `@honocube/audit`.
 */

import type { PluginTenantScope } from "./plugin-tenant.js";

export interface AuditFieldDiff {
  field: string;
  from: unknown;
  to: unknown;
}

export type AuditAction =
  | "create"
  | "update"
  | "delete"
  | "batch-update"
  | "batch-delete"
  | "transition"
  | "restore";

export interface AuditEntry<_AppContext = any> {
  id?: string | number;
  resource: string;
  recordId: string | number;
  action: AuditAction;
  actorId?: string | number | null;
  impersonatorId?: string | number | null;
  tenantId?: string | number | null;
  /**
   * Where the entry came from: `"kernel"` for mutation-seam entries,
   * `"manual"` for entries created through the plugin's manual-entry
   * route (actor/tenant server-forced, C4). Absent on legacy rows.
   */
  source?: "kernel" | "manual" | (string & {});
  diff?: AuditFieldDiff[];
  oldData?: Record<string, unknown> | null;
  newData?: Record<string, unknown> | null;
  metadata?: Record<string, unknown>;
  ip?: string | null;
  userAgent?: string | null;
  timestamp: string;
}

export interface AuditQueryFilter {
  resource?: string;
  recordId?: string | number;
  action?: string;
  actorId?: string | number;
  tenantId?: string | number;
  startDate?: string | number;
  endDate?: string | number;
  limit?: number;
}

export interface AuditManagerOptions {
  maxLogSize?: number;
  initialEntries?: AuditEntry[];
}

export interface AuditManager {
  record: (
    entry: Omit<AuditEntry, "id" | "timestamp"> & {
      id?: string | number;
      timestamp?: string;
    }
  ) => AuditEntry;
  // Every read/clear takes an explicit tenant scope (C4) — there is no
  // implicit all-tenants listing. Trusted operator code passes
  // SYSTEM_TENANT_SCOPE explicitly.
  getEntries: (scope: PluginTenantScope, filter?: AuditQueryFilter) => AuditEntry[];
  getEntry: (id: string | number, scope: PluginTenantScope) => AuditEntry | undefined;
  getRecordTrail: (resource: string, recordId: string | number, scope: PluginTenantScope) => AuditEntry[];
  clear: (scope: PluginTenantScope) => void;
}
