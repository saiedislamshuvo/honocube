-- Generated from @honocube/media/schema/sqlite (declareMediaAssetTable).
CREATE TABLE IF NOT EXISTS media_assets (
  id TEXT PRIMARY KEY, filename TEXT NOT NULL, mime_type TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0, url TEXT NOT NULL, path TEXT,
  checksum TEXT, record_id TEXT, collection TEXT, tenant_id TEXT,
  created_at TEXT, updated_at TEXT
);
CREATE INDEX IF NOT EXISTS media_assets_record_idx ON media_assets (collection, record_id);
CREATE INDEX IF NOT EXISTS media_assets_tenant_collection_record_idx ON media_assets (tenant_id, collection, record_id);
