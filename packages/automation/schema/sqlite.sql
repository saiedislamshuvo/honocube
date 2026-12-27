-- Generated from @honocube/automation/schema/sqlite (declareAutomationRuleTable / declareAutomationRunTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
CREATE TABLE "automation_rules" (
  "id" text PRIMARY KEY,
  "name" text NOT NULL,
  "description" text NULL,
  "enabled" integer NOT NULL DEFAULT true,
  "resource" text NOT NULL,
  "event" text NULL,
  "from_state" text NULL,
  "to_state" text NULL,
  "conditions" text NULL,
  "match_all" integer NULL,
  "condition_groups" text NULL,
  "condition_groups_match_all" integer NULL,
  "actions" text NOT NULL,
  "tenant_id" text NULL
);
CREATE INDEX "automation_rules_resource_enabled_idx" ON "automation_rules" ("resource", "enabled");
CREATE TABLE "automation_runs" (
  "id" text PRIMARY KEY,
  "rule_id" text NOT NULL,
  "rule_name" text NOT NULL,
  "trigger_event" text NOT NULL,
  "resource" text NOT NULL,
  "record_id" text NULL,
  "status" text NOT NULL,
  "timestamp" integer NOT NULL,
  "actions_executed" integer NOT NULL DEFAULT 0,
  "action_details" text NULL,
  "tenant_id" text NULL
);
CREATE INDEX "automation_runs_tenant_timestamp_idx" ON "automation_runs" ("tenant_id", "timestamp");
