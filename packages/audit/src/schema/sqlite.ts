/**
 * SQLite / Cloudflare D1 table factory for the audit log.
 * The single column contract — `schema/sqlite.sql` and the docs gist are
 * generated from this factory (scripts/generate-table-gists.mjs).
 */

import { sqliteTable, text, index } from "drizzle-orm/sqlite-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareAuditTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("audit_logs", nameOrOptions, options);
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    resource: text("resource").notNull(),
    recordId: text("record_id").notNull(),
    action: text("action").notNull(),
    actorId: text("actor_id"),
    impersonatorId: text("impersonator_id"),
    source: text("source"),
    tenantId: text("tenant_id"),
    diff: text("diff"), // JSON array of AuditFieldDiff
    oldData: text("old_data"), // JSON object
    newData: text("new_data"), // JSON object
    metadata: text("metadata"), // JSON object
    ip: text("ip"),
    userAgent: text("user_agent"),
    timestamp: text("timestamp").notNull(),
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
