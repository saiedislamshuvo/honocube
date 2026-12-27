/**
 * Drizzle-backed AuditLogStore (optional — import from `@honocube/audit/drizzle`).
 *
 * Bring your own table: copy the per-dialect gist from the
 * feature-tables guide into your schema/migration (or declare it with
 * the shipped `./schema/*` factories), then pass `{ db, table }`.
 * Existing tables with different JS property names work via the
 * `columns` mapping; differing storage shapes via `transforms`.
 * Honocube never creates the table.
 *
 * Values are shaped by the actual declared column: JSON fields are
 * native values in `jsonb`/`json` columns and JSON text in text
 * columns; timestamps are ISO text except date-mode columns, which
 * take a `Date`. Reads tolerate legacy rows (JSON stored as a string
 * in a native JSON column, `Date` timestamps).
 */

import { eq, and, desc, sql, or, isNull } from "drizzle-orm";
import type {
  AuditEntry,
  AuditQueryFilter,
  AuditFieldDiff,
  PluginTenantScope,
  TableAdapterOptions,
} from "@honocube/contracts";
import {
  tenantScopeMatches,
  tenantScopeCondition,
  createColumnMapper,
  shapeJsonForColumn,
  parseJsonColumn,
  shapeTimestampForColumn,
  parseTimestampColumn,
} from "@honocube/contracts";
import type { AuditLogStore } from "./store.js";

/** Canonical audit-log fields the adapter maps onto your table. */
export type AuditLogField =
  | "id"
  | "resource"
  | "recordId"
  | "action"
  | "actorId"
  | "impersonatorId"
  | "source"
  | "tenantId"
  | "diff"
  | "oldData"
  | "newData"
  | "metadata"
  | "ip"
  | "userAgent"
  | "timestamp";

export const AUDIT_LOG_FIELDS: readonly AuditLogField[] = [
  "id",
  "resource",
  "recordId",
  "action",
  "actorId",
  "impersonatorId",
  "source",
  "tenantId",
  "diff",
  "oldData",
  "newData",
  "metadata",
  "ip",
  "userAgent",
  "timestamp",
];

export type DrizzleAuditLogStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, AuditLogField>;

const JSON_FIELDS = ["diff", "oldData", "newData", "metadata"] as const;

export function createDrizzleAuditLogStore<TDb = any, TTable = any>(
  options: DrizzleAuditLogStoreOptions<TDb, TTable>
): AuditLogStore {
  const { db, table } = options as { db: any; table: any };
  // `source`/`tenantId` are optional for legacy tables predating those
  // columns (existing tables: `ALTER TABLE audit_logs ADD COLUMN
  // source TEXT`); mapping them explicitly makes them required. A
  // table without a tenant column fails closed on tenant scopes.
  const mapper = createColumnMapper<AuditLogField>({
    table,
    fields: AUDIT_LOG_FIELDS,
    optionalFields: ["source", "tenantId"],
    columns: options.columns,
    transforms: options.transforms,
    owner: "audit log store",
  });
  const col = (field: AuditLogField) => mapper.column(field) as any;

  const toValues = (entry: AuditEntry): Record<string, unknown> => {
    const record: Record<string, unknown> = {
      id: String(entry.id),
      resource: entry.resource,
      recordId: String(entry.recordId),
      action: entry.action,
      actorId: entry.actorId == null ? null : String(entry.actorId),
      impersonatorId:
        entry.impersonatorId == null ? null : String(entry.impersonatorId),
      source: entry.source ?? null,
      tenantId: entry.tenantId == null ? null : String(entry.tenantId),
      ip: entry.ip ?? null,
      userAgent: entry.userAgent ?? null,
      timestamp: shapeTimestampForColumn(col("timestamp"), entry.timestamp),
    };
    for (const field of JSON_FIELDS) {
      record[field] = shapeJsonForColumn(col(field), entry[field] ?? null);
    }
    return mapper.toDbValues(record as Partial<Record<AuditLogField, unknown>>);
  };

  const fromRow = (row: any): AuditEntry => {
    const record = mapper.fromDbRow(row);
    return {
      id: record.id as string,
      resource: record.resource as string,
      recordId: record.recordId as string,
      action: record.action as AuditEntry["action"],
      actorId: (record.actorId as string | null) ?? null,
      impersonatorId: (record.impersonatorId as string | null) ?? null,
      tenantId: (record.tenantId as string | null) ?? null,
      source: (record.source as string | null) ?? undefined,
      diff: parseJsonColumn(record.diff) as AuditFieldDiff[] | undefined,
      oldData: parseJsonColumn(record.oldData),
      newData: parseJsonColumn(record.newData),
      metadata: parseJsonColumn(record.metadata),
      ip: (record.ip as string | null) ?? null,
      userAgent: (record.userAgent as string | null) ?? null,
      timestamp: parseTimestampColumn(record.timestamp) as string,
    };
  };

  const record = async (input: AuditEntry): Promise<AuditEntry> => {
    const entry: AuditEntry = {
      ...input,
      id: input.id ?? `aud_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      timestamp: input.timestamp ?? new Date().toISOString(),
    };
    await db.insert(table).values(toValues(entry));
    return entry;
  };

  const tenantCond = (scope: PluginTenantScope) =>
    mapper.has("tenantId")
      ? tenantScopeCondition(scope, col("tenantId"), { eq, or, isNull })
      : undefined;
  const andAll = (conds: any[]) => {
    const present = conds.filter(Boolean);
    return present.length === 0 ? undefined : present.length === 1 ? present[0] : and(...present);
  };

  const getEntries = async (scope: PluginTenantScope, filter?: AuditQueryFilter): Promise<AuditEntry[]> => {
    const conds: any[] = [tenantCond(scope)];
    if (filter?.resource) conds.push(eq(col("resource"), filter.resource));
    if (filter?.recordId !== undefined) conds.push(eq(col("recordId"), String(filter.recordId)));
    if (filter?.action) conds.push(eq(col("action"), filter.action));
    if (filter?.actorId !== undefined) conds.push(eq(col("actorId"), String(filter.actorId)));
    if (filter?.startDate)
      conds.push(sql`${col("timestamp")} >= ${shapeTimestampForColumn(col("timestamp"), filter.startDate)}`);
    if (filter?.endDate)
      conds.push(sql`${col("timestamp")} <= ${shapeTimestampForColumn(col("timestamp"), filter.endDate)}`);

    let query = db.select().from(table);
    const where = andAll(conds);
    if (where) query = query.where(where);
    query = query.orderBy(desc(col("timestamp")));
    if (filter?.limit && filter.limit > 0) query = query.limit(filter.limit);

    const rows = await query;
    return rows.map(fromRow).filter((e: AuditEntry) => tenantScopeMatches(scope, e.tenantId));
  };

  const getEntry = async (id: string | number, scope: PluginTenantScope): Promise<AuditEntry | undefined> => {
    const rows = await db
      .select()
      .from(table)
      .where(andAll([eq(col("id"), String(id)), tenantCond(scope)]))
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
      .where(andAll([eq(col("resource"), resource), eq(col("recordId"), String(recordId)), tenantCond(scope)]))
      .orderBy(desc(col("timestamp")));
    return rows.map(fromRow).filter((e: AuditEntry) => tenantScopeMatches(scope, e.tenantId));
  };

  const clear = async (scope: PluginTenantScope): Promise<void> => {
    const cond = tenantCond(scope);
    if (cond) await db.delete(table).where(cond);
    else if (scope.mode === "system") await db.delete(table);
    // No tenant column + tenant scope: fail closed, delete nothing.
  };

  const deleteOlderThan = async (
    scope: PluginTenantScope,
    cutoffIso: string
  ): Promise<number> => {
    const cond = tenantCond(scope);
    // No tenant column + tenant scope: fail closed, delete nothing.
    if (!cond && scope.mode !== "system") return 0;
    const where = andAll([
      cond,
      sql`${col("timestamp")} < ${shapeTimestampForColumn(col("timestamp"), cutoffIso)}`,
    ]);
    // Count first (portable across dialects), then delete the same set.
    const rows = await db.select({ id: col("id") }).from(table).where(where);
    if (rows.length > 0) await db.delete(table).where(where);
    return rows.length;
  };

  return { record, getEntries, getEntry, getRecordTrail, clear, deleteOlderThan };
}
