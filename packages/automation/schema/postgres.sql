-- Generated from @honocube/automation/schema/postgres (declareAutomationRuleTable / declareAutomationRunTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
CREATE TABLE "automation_rules" (
  "id" text PRIMARY KEY,
  "name" text NOT NULL,
  "description" text NULL,
  "enabled" boolean NOT NULL DEFAULT true,
  "resource" text NOT NULL,
  "event" text NULL,
  "from_state" text NULL,
  "to_state" text NULL,
  "conditions" jsonb NULL,
  "match_all" boolean NULL,
  "condition_groups" jsonb NULL,
  "condition_groups_match_all" boolean NULL,
  "actions" jsonb NOT NULL,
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
  "timestamp" bigint NOT NULL,
  "actions_executed" integer NOT NULL DEFAULT 0,
  "action_details" jsonb NULL,
  "tenant_id" text NULL
);
CREATE INDEX "automation_runs_tenant_timestamp_idx" ON "automation_runs" ("tenant_id", "timestamp");
