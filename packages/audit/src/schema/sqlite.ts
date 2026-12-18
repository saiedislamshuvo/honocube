/**
 * SQLite / Cloudflare D1 table factory for the audit log.
 * The single column contract — `schema/sqlite.sql` is generated from this.
 */

import { sqliteTable, text } from "drizzle-orm/sqlite-core";

export function declareAuditTable(name = "audit_logs") {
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
  });
}

export type AuditTable = ReturnType<typeof declareAuditTable>;
