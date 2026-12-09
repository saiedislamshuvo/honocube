CREATE TABLE IF NOT EXISTS tenant_domains (
  id TEXT PRIMARY KEY,
  domain TEXT NOT NULL UNIQUE,
  tenant_id TEXT NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT false,
  verification_token TEXT NOT NULL,
  dns_records TEXT NOT NULL,
  ssl_status TEXT NOT NULL,
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  error TEXT
);
CREATE INDEX IF NOT EXISTS tenant_domains_tenant_idx ON tenant_domains (tenant_id);
