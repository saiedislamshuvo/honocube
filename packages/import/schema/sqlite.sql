-- Generated from @honocube/import/schema/sqlite (declareImportJobTable).
CREATE TABLE IF NOT EXISTS import_jobs (
  id TEXT PRIMARY KEY, collection TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', total_rows INTEGER NOT NULL DEFAULT 0,
  processed_rows INTEGER NOT NULL DEFAULT 0, creates INTEGER NOT NULL DEFAULT 0,
  updates INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0,
  error TEXT, tenant_id TEXT, created_at TEXT NOT NULL, updated_at TEXT
);
