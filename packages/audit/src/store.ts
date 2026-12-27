/**
 * AuditLogStore — the one persistence port for the activity log.
 *
 * Consumers pick a store (memory, Drizzle, or their own implementation);
 * the package never dictates a schema. The canonical row shape for the
 * provided Drizzle adapter is `declareAuditTable()` — see `./schema/*`.
 * Methods are async-friendly: sync implementations are fine, async ones
 * (Drizzle, remote stores) return promises the caller awaits.
 */

import type { AuditEntry, AuditQueryFilter, PluginTenantScope } from "@honocube/contracts";
import { tenantScopeMatches, tagMemoryStore } from "@honocube/contracts";

export interface AuditLogStore {
  record(
    entry: Omit<AuditEntry, "id" | "timestamp"> & {
      id?: string | number;
      timestamp?: string;
    }
  ): AuditEntry | Promise<AuditEntry>;
  // Every read/clear takes an explicit tenant scope (C4): another
  // tenant's entry reads as absent, clear only clears the caller's
  // tenant, and there is no implicit all-tenants listing. Trusted
  // operator code passes SYSTEM_TENANT_SCOPE explicitly.
  getEntries(scope: PluginTenantScope, filter?: AuditQueryFilter): AuditEntry[] | Promise<AuditEntry[]>;
  getEntry(id: string | number, scope: PluginTenantScope): (AuditEntry | undefined) | Promise<AuditEntry | undefined>;
  getRecordTrail(
    resource: string,
    recordId: string | number,
    scope: PluginTenantScope
  ): AuditEntry[] | Promise<AuditEntry[]>;
  clear(scope: PluginTenantScope): void | Promise<void>;
  /**
   * Retention: delete entries in scope with timestamp strictly
   * before `cutoffIso`; returns how many were deleted. Optional
   * for custom stores — retention refuses honestly without it.
   */
  deleteOlderThan?(scope: PluginTenantScope, cutoffIso: string): number | Promise<number>;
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

  const getEntries = (scope: PluginTenantScope, filter?: AuditQueryFilter): AuditEntry[] => {
    let result = entries.filter((e) => tenantScopeMatches(scope, e.tenantId));
    if (filter?.resource) result = result.filter((e) => e.resource === filter.resource);
    if (filter?.recordId !== undefined) result = result.filter((e) => String(e.recordId) === String(filter.recordId));
    if (filter?.action) result = result.filter((e) => e.action === filter.action);
    if (filter?.actorId !== undefined) result = result.filter((e) => String(e.actorId) === String(filter.actorId));
    if (filter?.startDate) result = result.filter((e) => e.timestamp >= String(filter.startDate));
    if (filter?.endDate) result = result.filter((e) => e.timestamp <= String(filter.endDate));
    if (filter?.limit && filter.limit > 0) result = result.slice(0, filter.limit);
    return result;
  };

  const getEntry = (id: string | number, scope: PluginTenantScope): AuditEntry | undefined => {
    const entry = entries.find((e) => String(e.id) === String(id));
    return entry && tenantScopeMatches(scope, entry.tenantId) ? entry : undefined;
  };

  const getRecordTrail = (resource: string, recordId: string | number, scope: PluginTenantScope): AuditEntry[] => {
    return entries.filter(
      (e) =>
        e.resource === resource &&
        String(e.recordId) === String(recordId) &&
        tenantScopeMatches(scope, e.tenantId)
    );
  };

  const clear = (scope: PluginTenantScope) => {
    for (let i = entries.length - 1; i >= 0; i--) {
      if (tenantScopeMatches(scope, entries[i]!.tenantId)) entries.splice(i, 1);
    }
  };

  const deleteOlderThan = (scope: PluginTenantScope, cutoffIso: string): number => {
    let deleted = 0;
    for (let i = entries.length - 1; i >= 0; i--) {
      if (tenantScopeMatches(scope, entries[i]!.tenantId) && entries[i]!.timestamp < cutoffIso) {
        entries.splice(i, 1);
        deleted++;
      }
    }
    return deleted;
  };

  return tagMemoryStore({ record, getEntries, getEntry, getRecordTrail, clear, deleteOlderThan }, "audit.store");
}
