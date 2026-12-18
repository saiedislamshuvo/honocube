/**
 * Audit trail contracts — the manager implementation lives in `@honocube/api`.
 */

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
  getEntries: (filter?: AuditQueryFilter) => AuditEntry[];
  getEntry: (id: string | number) => AuditEntry | undefined;
  getRecordTrail: (resource: string, recordId: string | number) => AuditEntry[];
  clear: () => void;
}
