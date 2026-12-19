-- Generated from @honocube/audit/schema/sqlite (declareAuditTable).
-- The column contract for createDrizzleAuditLogStore — regenerate when
-- src/schema/sqlite.ts changes.
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  resource TEXT NOT NULL,
  record_id TEXT NOT NULL,
  action TEXT NOT NULL,
  actor_id TEXT,
  impersonator_id TEXT,
  source TEXT,
  tenant_id TEXT,
  diff TEXT,
  old_data TEXT,
  new_data TEXT,
  metadata TEXT,
  ip TEXT,
  user_agent TEXT,
  timestamp TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_logs_record_idx ON audit_logs (resource, record_id);
CREATE INDEX IF NOT EXISTS audit_logs_timestamp_idx ON audit_logs (timestamp);
CREATE INDEX IF NOT EXISTS audit_logs_tenant_record_timestamp_idx ON audit_logs (tenant_id, resource, record_id, timestamp);
