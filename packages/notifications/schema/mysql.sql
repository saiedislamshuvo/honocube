-- Generated from @honocube/notifications/schema/mysql (declareNotificationTable / declareNotificationRuleTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
CREATE TABLE `notifications` (
  `id` varchar(64) PRIMARY KEY,
  `recipient_id` varchar(191) NOT NULL,
  `rule_id` varchar(64) NULL,
  `title` text NOT NULL,
  `body` mediumtext NOT NULL,
  `severity` varchar(32) NOT NULL DEFAULT 'info',
  `resource` varchar(191) NULL,
  `record_id` varchar(64) NULL,
  `data` json NULL,
  `read` boolean NOT NULL DEFAULT false,
  `created_at` bigint NOT NULL,
  `tenant_id` varchar(64) NULL
);
CREATE INDEX `notifications_tenant_recipient_read_created_idx` ON `notifications` (`tenant_id`, `recipient_id`, `read`, `created_at`);
CREATE TABLE `notification_rules` (
  `id` varchar(64) PRIMARY KEY,
  `name` varchar(191) NOT NULL,
  `description` text NULL,
  `enabled` boolean NOT NULL DEFAULT true,
  `resource` varchar(191) NOT NULL,
  `event` varchar(64) NULL,
  `conditions` json NULL,
  `audience` json NOT NULL,
  `match_all` boolean NULL,
  `template` json NOT NULL,
  `channels` json NOT NULL,
  `tenant_id` varchar(64) NULL
);
CREATE INDEX `notification_rules_resource_enabled_idx` ON `notification_rules` (`resource`, `enabled`);
