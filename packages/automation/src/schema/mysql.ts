/**
 * MySQL table factories for automation rules and runs.
 * The single column contract — `schema/mysql.sql` and the docs gist
 * are generated from these factories (scripts/generate-table-gists.mjs).
 * Indexed/key strings are varchar (never TEXT PRIMARY KEY).
 */

import {
  mysqlTable,
  varchar,
  text,
  boolean,
  int,
  bigint,
  json,
  index,
} from "drizzle-orm/mysql-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareAutomationRuleTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("automation_rules", nameOrOptions, options);
  return mysqlTable(name, {
    id: varchar("id", { length: 64 }).primaryKey(),
    name: varchar("name", { length: 191 }).notNull(),
    description: text("description"),
    enabled: boolean("enabled").notNull().default(true),
    resource: varchar("resource", { length: 191 }).notNull(),
    event: varchar("event", { length: 64 }),
    fromState: varchar("from_state", { length: 64 }),
    toState: varchar("to_state", { length: 64 }),
    conditions: json("conditions"),
    matchAll: boolean("match_all"),
    conditionGroups: json("condition_groups"),
    conditionGroupsMatchAll: boolean("condition_groups_match_all"),
    actions: json("actions").notNull(),
    tenantId: varchar("tenant_id", { length: 64 }),
  }, (table) => [
    // Dispatch enumerates wildcard + matching-resource rules (perf B).
    index(`${name}_resource_enabled_idx`).on(table.resource, table.enabled),
  ]);
}

export function declareAutomationRunTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("automation_runs", nameOrOptions, options);
  return mysqlTable(name, {
    id: varchar("id", { length: 64 }).primaryKey(),
    ruleId: varchar("rule_id", { length: 64 }).notNull(),
    ruleName: varchar("rule_name", { length: 191 }).notNull(),
    triggerEvent: varchar("trigger_event", { length: 64 }).notNull(),
    resource: varchar("resource", { length: 191 }).notNull(),
    recordId: varchar("record_id", { length: 64 }),
    status: varchar("status", { length: 32 }).notNull(),
    // Epoch milliseconds: bigint mode-number (int32 would overflow).
    timestamp: bigint("timestamp", { mode: "number" }).notNull(),
    actionsExecuted: int("actions_executed").notNull().default(0),
    actionDetails: json("action_details"),
    tenantId: varchar("tenant_id", { length: 64 }),
  }, (table) => [
    // Run-log list: tenant scope, newest first, limited (perf B).
    index(`${name}_tenant_timestamp_idx`).on(table.tenantId, table.timestamp),
  ]);
}

export type AutomationRuleTable = ReturnType<typeof declareAutomationRuleTable>;
export type AutomationRunTable = ReturnType<typeof declareAutomationRunTable>;
