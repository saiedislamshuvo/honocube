-- Generated from @honocube/webhooks/schema/mysql (declare*Table factories)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
CREATE TABLE `webhook_outboxeses` (
  `id` varchar(64) PRIMARY KEY,
  `resource` varchar(191) NOT NULL,
  `record_id` varchar(64) NOT NULL,
  `event` varchar(32) NOT NULL,
  `payload` json NULL,
  `headers` json NULL,
  `tenant_id` varchar(64) NULL,
  `status` varchar(16) NOT NULL DEFAULT 'pending',
  `attempts` int NOT NULL DEFAULT 0,
  `last_error` text NULL,
  `next_retry_at` datetime(3) NULL,
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NULL
);
CREATE INDEX `webhook_outboxeses_status_retry_idx` ON `webhook_outboxeses` (`status`, `next_retry_at`);
CREATE TABLE `webhook_deliveries` (
  `id` varchar(64) PRIMARY KEY,
  `outbox_id` varchar(64) NULL,
  `endpoint_url` varchar(512) NOT NULL,
  `event` varchar(32) NOT NULL,
  `attempt` int NOT NULL DEFAULT 1,
  `status_code` int NULL,
  `duration_ms` int NOT NULL DEFAULT 0,
  `error` text NULL,
  `request_headers` json NULL,
  `request_payload` json NULL,
  `response_body` text NULL,
  `tenant_id` varchar(64) NULL,
  `timestamp` datetime(3) NOT NULL
);
CREATE INDEX `webhook_deliveries_tenant_timestamp_idx` ON `webhook_deliveries` (`tenant_id`, `timestamp`);
CREATE TABLE `webhook_endpoints` (
  `id` varchar(64) PRIMARY KEY,
  `name` varchar(191) NULL,
  `description` text NULL,
  `url` varchar(512) NOT NULL,
  `secret` varchar(128) NOT NULL,
  `events` json NULL,
  `headers` json NULL,
  `enabled` boolean NOT NULL DEFAULT true,
  `tenant_id` varchar(64) NULL,
  `created_at` datetime(3) NULL,
  `updated_at` datetime(3) NULL
);
CREATE INDEX `webhook_endpoints_tenant_idx` ON `webhook_endpoints` (`tenant_id`);
