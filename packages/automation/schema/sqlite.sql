-- Generated from @honocube/automation/schema/sqlite (declare*Table).
CREATE TABLE IF NOT EXISTS automation_rules (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT,
  enabled INTEGER NOT NULL DEFAULT 1, resource TEXT NOT NULL, event TEXT,
  from_state TEXT, to_state TEXT, conditions TEXT, match_all INTEGER,
  actions TEXT NOT NULL, tenant_id TEXT
);
CREATE TABLE IF NOT EXISTS automation_runs (
  id TEXT PRIMARY KEY, rule_id TEXT NOT NULL, rule_name TEXT NOT NULL,
  trigger_event TEXT NOT NULL, resource TEXT NOT NULL, record_id TEXT,
  status TEXT NOT NULL, timestamp INTEGER NOT NULL,
  actions_executed INTEGER NOT NULL DEFAULT 0, action_details TEXT,
  tenant_id TEXT
);
CREATE INDEX IF NOT EXISTS automation_rules_resource_enabled_idx ON automation_rules (resource, enabled);
CREATE INDEX IF NOT EXISTS automation_runs_tenant_timestamp_idx ON automation_runs (tenant_id, timestamp);
