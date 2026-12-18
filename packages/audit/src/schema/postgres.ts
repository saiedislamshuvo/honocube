/**
 * PostgreSQL table factory for the audit log.
 * The single column contract — `schema/postgres.sql` is generated from this.
 */

import { pgTable, text, jsonb, timestamp } from "drizzle-orm/pg-core";

export function declareAuditTable(name = "audit_logs") {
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
  });
}

export type AuditTable = ReturnType<typeof declareAuditTable>;
