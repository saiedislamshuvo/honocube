-- Generated from @honocube/audit/schema/mysql (declareAuditTable).
-- The column contract for createDrizzleAuditLogStore — regenerate when
-- src/schema/mysql.ts changes.
CREATE TABLE IF NOT EXISTS audit_logs (
  id VARCHAR(64) PRIMARY KEY,
  resource VARCHAR(191) NOT NULL,
  record_id VARCHAR(64) NOT NULL,
  action VARCHAR(32) NOT NULL,
  actor_id VARCHAR(64),
  impersonator_id VARCHAR(64),
  source VARCHAR(32),
  tenant_id VARCHAR(64),
  diff JSON,
  old_data JSON,
  new_data JSON,
  metadata JSON,
  ip VARCHAR(64),
  user_agent TEXT,
  timestamp TIMESTAMP NOT NULL,
  INDEX audit_logs_tenant_record_timestamp_idx (tenant_id, resource, record_id, timestamp),
  INDEX audit_logs_record_idx (resource, record_id),
  INDEX audit_logs_timestamp_idx (timestamp)
);
