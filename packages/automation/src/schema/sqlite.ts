/**
 * SQLite / Cloudflare D1 table factories for automation rules and runs.
 * The single column contract — `schema/sqlite.sql` and the docs gist
 * are generated from these factories (scripts/generate-table-gists.mjs).
 * The run `timestamp` is epoch milliseconds; SQLite integers are 64-bit.
 */

import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareAutomationRuleTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("automation_rules", nameOrOptions, options);
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    resource: text("resource").notNull(),
    event: text("event"),
    fromState: text("from_state"),
    toState: text("to_state"),
    conditions: text("conditions"), // JSON
    matchAll: integer("match_all", { mode: "boolean" }),
    conditionGroups: text("condition_groups"), // JSON
    conditionGroupsMatchAll: integer("condition_groups_match_all", { mode: "boolean" }),
    actions: text("actions").notNull(), // JSON
    tenantId: text("tenant_id"),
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
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    ruleId: text("rule_id").notNull(),
    ruleName: text("rule_name").notNull(),
    triggerEvent: text("trigger_event").notNull(),
    resource: text("resource").notNull(),
    recordId: text("record_id"),
    status: text("status").notNull(),
    timestamp: integer("timestamp").notNull(),
    actionsExecuted: integer("actions_executed").notNull().default(0),
    actionDetails: text("action_details"), // JSON
    tenantId: text("tenant_id"),
  }, (table) => [
    // Run-log list: tenant scope, newest first, limited (perf B).
    index(`${name}_tenant_timestamp_idx`).on(table.tenantId, table.timestamp),
  ]);
}

export type AutomationRuleTable = ReturnType<typeof declareAutomationRuleTable>;
export type AutomationRunTable = ReturnType<typeof declareAutomationRunTable>;
