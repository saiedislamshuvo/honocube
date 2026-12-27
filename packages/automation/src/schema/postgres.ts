/**
 * PostgreSQL table factories for automation rules and runs.
 * The single column contract — `schema/postgres.sql` and the docs gist
 * are generated from these factories (scripts/generate-table-gists.mjs).
 */

import {
  pgTable,
  text,
  boolean,
  integer,
  bigint,
  jsonb,
  index,
} from "drizzle-orm/pg-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareAutomationRuleTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("automation_rules", nameOrOptions, options);
  return pgTable(name, {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    enabled: boolean("enabled").notNull().default(true),
    resource: text("resource").notNull(),
    event: text("event"),
    fromState: text("from_state"),
    toState: text("to_state"),
    conditions: jsonb("conditions"),
    matchAll: boolean("match_all"),
    conditionGroups: jsonb("condition_groups"),
    conditionGroupsMatchAll: boolean("condition_groups_match_all"),
    actions: jsonb("actions").notNull(),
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
  return pgTable(name, {
    id: text("id").primaryKey(),
    ruleId: text("rule_id").notNull(),
    ruleName: text("rule_name").notNull(),
    triggerEvent: text("trigger_event").notNull(),
    resource: text("resource").notNull(),
    recordId: text("record_id"),
    status: text("status").notNull(),
    // Epoch milliseconds: bigint mode-number (int32 would overflow).
    timestamp: bigint("timestamp", { mode: "number" }).notNull(),
    actionsExecuted: integer("actions_executed").notNull().default(0),
    actionDetails: jsonb("action_details"),
    tenantId: text("tenant_id"),
  }, (table) => [
    // Run-log list: tenant scope, newest first, limited (perf B).
    index(`${name}_tenant_timestamp_idx`).on(table.tenantId, table.timestamp),
  ]);
}

export type AutomationRuleTable = ReturnType<typeof declareAutomationRuleTable>;
export type AutomationRunTable = ReturnType<typeof declareAutomationRunTable>;
