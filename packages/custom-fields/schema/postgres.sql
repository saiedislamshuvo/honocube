-- Generated from @honocube/custom-fields/schema/sqlite (declareCustomFieldTable).
CREATE TABLE IF NOT EXISTS custom_fields (
  id TEXT PRIMARY KEY, collection TEXT NOT NULL, name TEXT NOT NULL,
  label TEXT NOT NULL, type TEXT NOT NULL, options TEXT, default_value TEXT,
  placeholder TEXT, description TEXT, required BOOLEAN, position INTEGER,
  tenant_id TEXT
);
CREATE INDEX IF NOT EXISTS custom_fields_collection_tenant_idx ON custom_fields (collection, tenant_id);
