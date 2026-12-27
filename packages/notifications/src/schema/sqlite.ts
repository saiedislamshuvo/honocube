/**
 * SQLite / Cloudflare D1 table factories for in-app notifications and rules.
 * The single column contract — `schema/sqlite.sql` and the docs gist
 * are generated from these factories (scripts/generate-table-gists.mjs).
 * `created_at` is epoch milliseconds; SQLite integers are 64-bit.
 */

import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareNotificationTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("notifications", nameOrOptions, options);
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    // Inbox owner — required; notifications are per-user.
    recipientId: text("recipient_id").notNull(),
    ruleId: text("rule_id"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    severity: text("severity").notNull().default("info"),
    resource: text("resource"),
    recordId: text("record_id"),
    data: text("data"), // JSON
    read: integer("read", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at").notNull(),
    tenantId: text("tenant_id"),
  }, (table) => [
    // Inbox list / unread count / mark-all-read (perf B).
    index(`${name}_tenant_recipient_read_created_idx`).on(table.tenantId, table.recipientId, table.read, table.createdAt),
  ]);
}

export function declareNotificationRuleTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("notification_rules", nameOrOptions, options);
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    resource: text("resource").notNull(),
    event: text("event"),
    conditions: text("conditions"), // JSON
    audience: text("audience").notNull(), // JSON: user | role | all
    matchAll: integer("match_all", { mode: "boolean" }),
    template: text("template").notNull(), // JSON
    channels: text("channels").notNull(), // JSON
    tenantId: text("tenant_id"),
  }, (table) => [
    // Dispatch enumerates wildcard + matching-resource rules (perf B).
    index(`${name}_resource_enabled_idx`).on(table.resource, table.enabled),
  ]);
}

export type NotificationTable = ReturnType<typeof declareNotificationTable>;
export type NotificationRuleTable = ReturnType<typeof declareNotificationRuleTable>;
