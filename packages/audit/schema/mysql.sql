-- Generated from @honocube/audit/schema/mysql (declareAuditTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates this table.
CREATE TABLE `audit_logs` (
  `id` varchar(64) PRIMARY KEY,
  `resource` varchar(191) NOT NULL,
  `record_id` varchar(64) NOT NULL,
  `action` varchar(32) NOT NULL,
  `actor_id` varchar(64),
  `impersonator_id` varchar(64),
  `source` varchar(32),
  `tenant_id` varchar(64),
  `diff` json,
  `old_data` json,
  `new_data` json,
  `metadata` json,
  `ip` varchar(64),
  `user_agent` text,
  `timestamp` timestamp NOT NULL
);
CREATE INDEX `audit_logs_tenant_record_timestamp_idx` ON `audit_logs` (`tenant_id`, `resource`, `record_id`, `timestamp`);
CREATE INDEX `audit_logs_record_idx` ON `audit_logs` (`resource`, `record_id`);
CREATE INDEX `audit_logs_timestamp_idx` ON `audit_logs` (`timestamp`);
