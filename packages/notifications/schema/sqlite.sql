-- Generated from @honocube/notifications/schema/sqlite (declare*Table).
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY, rule_id TEXT, title TEXT NOT NULL, body TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info', resource TEXT, record_id TEXT,
  data TEXT, read INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
  tenant_id TEXT
);
CREATE TABLE IF NOT EXISTS notification_rules (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT,
  enabled INTEGER NOT NULL DEFAULT 1, resource TEXT NOT NULL, event TEXT,
  conditions TEXT, match_all INTEGER, template TEXT NOT NULL,
  channels TEXT NOT NULL, tenant_id TEXT
);
CREATE INDEX IF NOT EXISTS notifications_tenant_read_created_idx ON notifications (tenant_id, read, created_at);
CREATE INDEX IF NOT EXISTS notification_rules_resource_enabled_idx ON notification_rules (resource, enabled);
