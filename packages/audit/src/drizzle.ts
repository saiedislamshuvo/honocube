/**
 * Drizzle-backed AuditLogStore (optional — import from `@honocube/audit/drizzle`).
 *
 * Bring any table with the `declareAuditTable` property shape (or one of the
 * shipped `./schema/*` factories). JSON fields are stored as JSON strings and
 * parsed on read so the adapter behaves identically on SQLite/Postgres/MySQL.
 */

import { eq, and, desc, sql } from "drizzle-orm";
import type { AuditEntry, AuditQueryFilter, AuditFieldDiff } from "@honocube/contracts";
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

function toRow(entry: AuditEntry): Record<string, unknown> {
  return {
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
    timestamp: entry.timestamp,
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
    diff: parseJson(row.diff) as AuditFieldDiff[] | undefined,
    oldData: parseJson(row.oldData),
    newData: parseJson(row.newData),
    metadata: parseJson(row.metadata),
    ip: row.ip ?? null,
    userAgent: row.userAgent ?? null,
    timestamp: row.timestamp,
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
    await db.insert(table).values(toRow(entry));
    return entry;
  };

  const getEntries = async (filter?: AuditQueryFilter): Promise<AuditEntry[]> => {
    const conds: any[] = [];
    if (filter?.resource) conds.push(eq(table.resource, filter.resource));
    if (filter?.recordId !== undefined) conds.push(eq(table.recordId, String(filter.recordId)));
    if (filter?.action) conds.push(eq(table.action, filter.action));
    if (filter?.actorId !== undefined) conds.push(eq(table.actorId, String(filter.actorId)));
    if (filter?.tenantId !== undefined) conds.push(eq(table.tenantId, String(filter.tenantId)));
    if (filter?.startDate) conds.push(sql`${table.timestamp} >= ${String(filter.startDate)}`);
    if (filter?.endDate) conds.push(sql`${table.timestamp} <= ${String(filter.endDate)}`);

    let query = db.select().from(table);
    if (conds.length > 0) query = query.where(conds.length === 1 ? conds[0] : and(...conds));
    query = query.orderBy(desc(table.timestamp));
    if (filter?.limit && filter.limit > 0) query = query.limit(filter.limit);

    const rows = await query;
    return rows.map(fromRow);
  };

  const getEntry = async (id: string | number): Promise<AuditEntry | undefined> => {
    const rows = await db.select().from(table).where(eq(table.id, String(id))).limit(1);
    return rows.length > 0 ? fromRow(rows[0]) : undefined;
  };

  const getRecordTrail = async (
    resource: string,
    recordId: string | number
  ): Promise<AuditEntry[]> => {
    const rows = await db
      .select()
      .from(table)
      .where(and(eq(table.resource, resource), eq(table.recordId, String(recordId))))
      .orderBy(desc(table.timestamp));
    return rows.map(fromRow);
  };

  const clear = async (): Promise<void> => {
    await db.delete(table);
  };

  return { record, getEntries, getEntry, getRecordTrail, clear };
}
