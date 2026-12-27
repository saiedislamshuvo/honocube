-- Generated from @honocube/automation/schema/mysql (declareAutomationRuleTable / declareAutomationRunTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
CREATE TABLE `automation_rules` (
  `id` varchar(64) PRIMARY KEY,
  `name` varchar(191) NOT NULL,
  `description` text NULL,
  `enabled` boolean NOT NULL DEFAULT true,
  `resource` varchar(191) NOT NULL,
  `event` varchar(64) NULL,
  `from_state` varchar(64) NULL,
  `to_state` varchar(64) NULL,
  `conditions` json NULL,
  `match_all` boolean NULL,
  `condition_groups` json NULL,
  `condition_groups_match_all` boolean NULL,
  `actions` json NOT NULL,
  `tenant_id` varchar(64) NULL
);
CREATE INDEX `automation_rules_resource_enabled_idx` ON `automation_rules` (`resource`, `enabled`);
CREATE TABLE `automation_runs` (
  `id` varchar(64) PRIMARY KEY,
  `rule_id` varchar(64) NOT NULL,
  `rule_name` varchar(191) NOT NULL,
  `trigger_event` varchar(64) NOT NULL,
  `resource` varchar(191) NOT NULL,
  `record_id` varchar(64) NULL,
  `status` varchar(32) NOT NULL,
  `timestamp` bigint NOT NULL,
  `actions_executed` int NOT NULL DEFAULT 0,
  `action_details` json NULL,
  `tenant_id` varchar(64) NULL
);
CREATE INDEX `automation_runs_tenant_timestamp_idx` ON `automation_runs` (`tenant_id`, `timestamp`);
