/**
 * MySQL table factories for in-app notifications and rules.
 * The single column contract — `schema/mysql.sql` and the docs gist
 * are generated from these factories (scripts/generate-table-gists.mjs).
 * Indexed/key strings are varchar (never TEXT PRIMARY KEY); long
 * content is mediumtext.
 */

import {
  mysqlTable,
  varchar,
  text,
  mediumtext,
  boolean,
  bigint,
  json,
  index,
} from "drizzle-orm/mysql-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareNotificationTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("notifications", nameOrOptions, options);
  return mysqlTable(name, {
    id: varchar("id", { length: 64 }).primaryKey(),
    // Inbox owner — required; notifications are per-user.
    recipientId: varchar("recipient_id", { length: 191 }).notNull(),
    ruleId: varchar("rule_id", { length: 64 }),
    title: text("title").notNull(),
    body: mediumtext("body").notNull(),
    severity: varchar("severity", { length: 32 }).notNull().default("info"),
    resource: varchar("resource", { length: 191 }),
    recordId: varchar("record_id", { length: 64 }),
    data: json("data"),
    read: boolean("read").notNull().default(false),
    // Epoch milliseconds: bigint mode-number (int32 would overflow).
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    tenantId: varchar("tenant_id", { length: 64 }),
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
  return mysqlTable(name, {
    id: varchar("id", { length: 64 }).primaryKey(),
    name: varchar("name", { length: 191 }).notNull(),
    description: text("description"),
    enabled: boolean("enabled").notNull().default(true),
    resource: varchar("resource", { length: 191 }).notNull(),
    event: varchar("event", { length: 64 }),
    conditions: json("conditions"),
    audience: json("audience").notNull(), // user | role | all
    matchAll: boolean("match_all"),
    template: json("template").notNull(),
    channels: json("channels").notNull(),
    tenantId: varchar("tenant_id", { length: 64 }),
  }, (table) => [
    // Dispatch enumerates wildcard + matching-resource rules (perf B).
    index(`${name}_resource_enabled_idx`).on(table.resource, table.enabled),
  ]);
}

export type NotificationTable = ReturnType<typeof declareNotificationTable>;
export type NotificationRuleTable = ReturnType<typeof declareNotificationRuleTable>;
