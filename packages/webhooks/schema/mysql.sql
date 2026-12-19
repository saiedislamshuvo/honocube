-- Generated from @honocube/webhooks/schema/sqlite (declare*Table factories).
CREATE TABLE IF NOT EXISTS webhook_outbox (
  id TEXT PRIMARY KEY, resource TEXT NOT NULL, record_id TEXT NOT NULL,
  event TEXT NOT NULL, payload TEXT, headers TEXT, tenant_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending', attempts INT NOT NULL DEFAULT 0,
  last_error TEXT, next_retry_at TEXT, created_at TEXT NOT NULL, updated_at TEXT,
  INDEX webhook_outbox_status_retry_idx (status, next_retry_at)
);
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY, outbox_id TEXT, endpoint_url TEXT NOT NULL,
  event TEXT NOT NULL, attempt INT NOT NULL DEFAULT 1, status_code INT,
  duration_ms INT NOT NULL DEFAULT 0, error TEXT, request_headers TEXT,
  request_payload TEXT, response_body TEXT, tenant_id TEXT, timestamp TEXT NOT NULL,
  INDEX webhook_deliveries_tenant_timestamp_idx (tenant_id, timestamp)
);
CREATE TABLE IF NOT EXISTS webhook_endpoints (
  id TEXT PRIMARY KEY, name TEXT, description TEXT, url TEXT NOT NULL,
  secret TEXT NOT NULL, events TEXT, headers TEXT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE, tenant_id TEXT,
  created_at TEXT, updated_at TEXT,
  INDEX webhook_endpoints_tenant_idx (tenant_id)
);
