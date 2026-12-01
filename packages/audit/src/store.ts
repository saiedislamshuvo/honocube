/**
 * AuditLogStore — the one persistence port for the activity log.
 *
 * Consumers pick a store (memory, Drizzle, or their own implementation);
 * the package never dictates a schema. The canonical row shape for the
 * provided Drizzle adapter is `declareAuditTable()` — see `./schema/*`.
 * Methods are async-friendly: sync implementations are fine, async ones
 * (Drizzle, remote stores) return promises the caller awaits.
 */

import type { AuditEntry, AuditQueryFilter } from "@honocube/contracts";

export interface AuditLogStore {
  record(
    entry: Omit<AuditEntry, "id" | "timestamp"> & {
      id?: string | number;
      timestamp?: string;
    }
  ): AuditEntry | Promise<AuditEntry>;
  getEntries(filter?: AuditQueryFilter): AuditEntry[] | Promise<AuditEntry[]>;
  getEntry(id: string | number): (AuditEntry | undefined) | Promise<AuditEntry | undefined>;
  getRecordTrail(
    resource: string,
    recordId: string | number
  ): AuditEntry[] | Promise<AuditEntry[]>;
  clear(): void | Promise<void>;
}

/**
 * In-memory audit log (tests, demos, single-isolate use). Capped to avoid
 * unbounded growth — on Cloudflare Workers this state dies with the isolate,
 * so production apps should use the Drizzle store or their own port.
 */
export function createMemoryAuditLogStore(options: {
  maxLogSize?: number;
  initialEntries?: AuditEntry[];
} = {}): AuditLogStore {
  const maxLogSize = options.maxLogSize ?? 1000;
  const entries: AuditEntry[] = [];

  if (options.initialEntries) {
    for (const entry of options.initialEntries) {
      entries.push({ ...entry });
    }
  }

  const record = (
    input: Omit<AuditEntry, "id" | "timestamp"> & {
      id?: string | number;
      timestamp?: string;
    }
  ): AuditEntry => {
    const entry: AuditEntry = {
      ...input,
      id: input.id ?? `aud_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      timestamp: input.timestamp ?? new Date().toISOString(),
    };
    entries.unshift(entry);
    if (entries.length > maxLogSize) {
      entries.length = maxLogSize;
    }
    return entry;
  };

  const getEntries = (filter?: AuditQueryFilter): AuditEntry[] => {
    let result = entries;
    if (filter?.resource) result = result.filter((e) => e.resource === filter.resource);
    if (filter?.recordId !== undefined) result = result.filter((e) => String(e.recordId) === String(filter.recordId));
    if (filter?.action) result = result.filter((e) => e.action === filter.action);
    if (filter?.actorId !== undefined) result = result.filter((e) => String(e.actorId) === String(filter.actorId));
    if (filter?.tenantId !== undefined) result = result.filter((e) => String(e.tenantId) === String(filter.tenantId));
    if (filter?.startDate) result = result.filter((e) => e.timestamp >= String(filter.startDate));
    if (filter?.endDate) result = result.filter((e) => e.timestamp <= String(filter.endDate));
    if (filter?.limit && filter.limit > 0) result = result.slice(0, filter.limit);
    return result;
  };

  const getEntry = (id: string | number): AuditEntry | undefined => {
    return entries.find((e) => String(e.id) === String(id));
  };

  const getRecordTrail = (resource: string, recordId: string | number): AuditEntry[] => {
    return entries.filter((e) => e.resource === resource && String(e.recordId) === String(recordId));
  };

  const clear = () => {
    entries.length = 0;
  };

  return { record, getEntries, getEntry, getRecordTrail, clear };
}
