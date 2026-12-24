/**
 * MySQL table factory for the audit log.
 * The single column contract — `schema/mysql.sql` and the docs gist are
 * generated from this factory (scripts/generate-table-gists.mjs).
 */

import { mysqlTable, varchar, text, json, timestamp, index } from "drizzle-orm/mysql-core";

export function declareAuditTable(name = "audit_logs") {
  return mysqlTable(name, {
    id: varchar("id", { length: 64 }).primaryKey(),
    resource: varchar("resource", { length: 191 }).notNull(),
    recordId: varchar("record_id", { length: 64 }).notNull(),
    action: varchar("action", { length: 32 }).notNull(),
    actorId: varchar("actor_id", { length: 64 }),
    impersonatorId: varchar("impersonator_id", { length: 64 }),
    source: varchar("source", { length: 32 }),
    tenantId: varchar("tenant_id", { length: 64 }),
    diff: json("diff"),
    oldData: json("old_data"),
    newData: json("new_data"),
    metadata: json("metadata"),
    ip: varchar("ip", { length: 64 }),
    userAgent: text("user_agent"),
    timestamp: timestamp("timestamp").notNull(),
  }, (table) => [
    // Record trail / filtered entries: tenant + resource + record,
    // newest first (perf B). Record/timestamp indexes serve
    // system-scope resource and time-range lookups.
    index(`${name}_tenant_record_timestamp_idx`).on(table.tenantId, table.resource, table.recordId, table.timestamp),
    index(`${name}_record_idx`).on(table.resource, table.recordId),
    index(`${name}_timestamp_idx`).on(table.timestamp),
  ]);
}

export type AuditTable = ReturnType<typeof declareAuditTable>;
