/**
 * PostgreSQL table factory for the audit log.
 * The single column contract — `schema/postgres.sql` and the docs gist are
 * generated from this factory (scripts/generate-table-gists.mjs).
 */

import { pgTable, text, jsonb, timestamp, index } from "drizzle-orm/pg-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareAuditTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("audit_logs", nameOrOptions, options);
  return pgTable(name, {
    id: text("id").primaryKey(),
    resource: text("resource").notNull(),
    recordId: text("record_id").notNull(),
    action: text("action").notNull(),
    actorId: text("actor_id"),
    impersonatorId: text("impersonator_id"),
    source: text("source"),
    tenantId: text("tenant_id"),
    diff: jsonb("diff"), // AuditFieldDiff[]
    oldData: jsonb("old_data"),
    newData: jsonb("new_data"),
    metadata: jsonb("metadata"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    timestamp: timestamp("timestamp", { withTimezone: true, mode: "string" }).notNull(),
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
