/**
 * PostgreSQL table factories for in-app notifications and rules.
 * The single column contract — `schema/postgres.sql` and the docs gist
 * are generated from these factories (scripts/generate-table-gists.mjs).
 */

import { pgTable, text, boolean, bigint, jsonb, index } from "drizzle-orm/pg-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareNotificationTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("notifications", nameOrOptions, options);
  return pgTable(name, {
    id: text("id").primaryKey(),
    // Inbox owner — required; notifications are per-user.
    recipientId: text("recipient_id").notNull(),
    ruleId: text("rule_id"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    severity: text("severity").notNull().default("info"),
    resource: text("resource"),
    recordId: text("record_id"),
    data: jsonb("data"),
    read: boolean("read").notNull().default(false),
    // Epoch milliseconds: bigint mode-number (int32 would overflow).
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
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
  return pgTable(name, {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    enabled: boolean("enabled").notNull().default(true),
    resource: text("resource").notNull(),
    event: text("event"),
    conditions: jsonb("conditions"),
    audience: jsonb("audience").notNull(), // user | role | all
    matchAll: boolean("match_all"),
    template: jsonb("template").notNull(),
    channels: jsonb("channels").notNull(),
    tenantId: text("tenant_id"),
  }, (table) => [
    // Dispatch enumerates wildcard + matching-resource rules (perf B).
    index(`${name}_resource_enabled_idx`).on(table.resource, table.enabled),
  ]);
}

export type NotificationTable = ReturnType<typeof declareNotificationTable>;
export type NotificationRuleTable = ReturnType<typeof declareNotificationRuleTable>;
