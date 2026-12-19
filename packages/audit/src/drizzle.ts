/**
 * Drizzle-backed AuditLogStore (optional — import from `@honocube/audit/drizzle`).
 *
 * Bring any table with the `declareAuditTable` property shape (or one of the
 * shipped `./schema/*` factories). JSON fields are stored as JSON strings and
 * parsed on read so the adapter behaves identically on SQLite/Postgres/MySQL.
 */

import { eq, and, desc, sql, or, isNull } from "drizzle-orm";
import type { AuditEntry, AuditQueryFilter, AuditFieldDiff, PluginTenantScope } from "@honocube/contracts";
import { tenantScopeMatches, tenantScopeCondition } from "@honocube/contracts";
import type { AuditLogStore } from "./store.js";

export interface DrizzleAuditLogStoreOptions {
  /** Drizzle database instance (any dialect). */
  db: any;
  /** Table with the declareAuditTable property shape. */
  table: any;
}

function parseJson(value: unknown): any {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

/**
 * Column-aware audit stamp: the shipped MySQL factory declares a
 * date-mode `timestamp` column whose mapper expects a Date (an ISO
 * string crashed it), while the PostgreSQL factory is string-mode
 * and SQLite is text. Shape by the table's actual column.
 */
function stampForTable(table: any, value: unknown): unknown {
  const when = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(when.getTime())) return value;
  return table?.timestamp?.dataType === "date" ? when : when.toISOString();
}

function toRow(entry: AuditEntry, table?: any): Record<string, unknown> {
  return {
    // `source` column added by the C4 schema factories; only written
    // when the consumer's table declares it (existing tables need
    // `ALTER TABLE audit_logs ADD COLUMN source TEXT`).
    ...(table?.source ? { source: entry.source ?? null } : {}),
    id: String(entry.id ?? `aud_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`),
    resource: entry.resource,
    recordId: String(entry.recordId),
    action: entry.action,
    actorId: entry.actorId == null ? null : String(entry.actorId),
    impersonatorId: entry.impersonatorId == null ? null : String(entry.impersonatorId),
    tenantId: entry.tenantId == null ? null : String(entry.tenantId),
    diff: entry.diff ? JSON.stringify(entry.diff) : null,
    oldData: entry.oldData ? JSON.stringify(entry.oldData) : null,
    newData: entry.newData ? JSON.stringify(entry.newData) : null,
    metadata: entry.metadata ? JSON.stringify(entry.metadata) : null,
    ip: entry.ip ?? null,
    userAgent: entry.userAgent ?? null,
    timestamp: stampForTable(table, entry.timestamp),
  };
}

function fromRow(row: any): AuditEntry {
  return {
    id: row.id,
    resource: row.resource,
    recordId: row.recordId,
    action: row.action,
    actorId: row.actorId ?? null,
    impersonatorId: row.impersonatorId ?? null,
    tenantId: row.tenantId ?? null,
    source: row.source ?? undefined,
    diff: parseJson(row.diff) as AuditFieldDiff[] | undefined,
    oldData: parseJson(row.oldData),
    newData: parseJson(row.newData),
    metadata: parseJson(row.metadata),
    ip: row.ip ?? null,
    userAgent: row.userAgent ?? null,
    // Date-mode columns read back as Date; the entry contract is ISO text.
    timestamp: row.timestamp instanceof Date ? row.timestamp.toISOString() : row.timestamp,
  };
}

export function createDrizzleAuditLogStore(
  options: DrizzleAuditLogStoreOptions
): AuditLogStore {
  const { db, table } = options;

  const record = async (input: AuditEntry): Promise<AuditEntry> => {
    const entry: AuditEntry = {
      ...input,
      id: input.id ?? `aud_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      timestamp: input.timestamp ?? new Date().toISOString(),
    };
    await db.insert(table).values(toRow(entry, table));
    return entry;
  };

  const tenantCond = (scope: PluginTenantScope) =>
    table.tenantId ? tenantScopeCondition(scope, table.tenantId, { eq, or, isNull }) : undefined;
  const andAll = (conds: any[]) => {
    const present = conds.filter(Boolean);
    return present.length === 0 ? undefined : present.length === 1 ? present[0] : and(...present);
  };

  const getEntries = async (scope: PluginTenantScope, filter?: AuditQueryFilter): Promise<AuditEntry[]> => {
    const conds: any[] = [tenantCond(scope)];
    if (filter?.resource) conds.push(eq(table.resource, filter.resource));
    if (filter?.recordId !== undefined) conds.push(eq(table.recordId, String(filter.recordId)));
    if (filter?.action) conds.push(eq(table.action, filter.action));
    if (filter?.actorId !== undefined) conds.push(eq(table.actorId, String(filter.actorId)));
    if (filter?.startDate) conds.push(sql`${table.timestamp} >= ${stampForTable(table, filter.startDate)}`);
    if (filter?.endDate) conds.push(sql`${table.timestamp} <= ${stampForTable(table, filter.endDate)}`);

    let query = db.select().from(table);
    const where = andAll(conds);
    if (where) query = query.where(where);
    query = query.orderBy(desc(table.timestamp));
    if (filter?.limit && filter.limit > 0) query = query.limit(filter.limit);

    const rows = await query;
    return rows.map(fromRow).filter((e: AuditEntry) => tenantScopeMatches(scope, e.tenantId));
  };

  const getEntry = async (id: string | number, scope: PluginTenantScope): Promise<AuditEntry | undefined> => {
    const rows = await db
      .select()
      .from(table)
      .where(andAll([eq(table.id, String(id)), tenantCond(scope)]))
      .limit(1);
    const entry = rows.length > 0 ? fromRow(rows[0]) : undefined;
    return entry && tenantScopeMatches(scope, entry.tenantId) ? entry : undefined;
  };

  const getRecordTrail = async (
    resource: string,
    recordId: string | number,
    scope: PluginTenantScope
  ): Promise<AuditEntry[]> => {
    const rows = await db
      .select()
      .from(table)
      .where(andAll([eq(table.resource, resource), eq(table.recordId, String(recordId)), tenantCond(scope)]))
      .orderBy(desc(table.timestamp));
    return rows.map(fromRow).filter((e: AuditEntry) => tenantScopeMatches(scope, e.tenantId));
  };

  const clear = async (scope: PluginTenantScope): Promise<void> => {
    const cond = tenantCond(scope);
    if (cond) await db.delete(table).where(cond);
    else if (scope.mode === "system") await db.delete(table);
    // No tenant column + tenant scope: fail closed, delete nothing.
  };

  return { record, getEntries, getEntry, getRecordTrail, clear };
}
