/**
 * SQLite table factories for automation rules and runs.
 * The single column contract — `schema/sqlite.sql` is generated from these.
 */

import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

export function declareAutomationRuleTable(name = "automation_rules") {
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
    actions: text("actions").notNull(), // JSON
    tenantId: text("tenant_id"),
  });
}

export function declareAutomationRunTable(name = "automation_runs") {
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
  });
}
