-- Generated from @honocube/metadata/schema/postgres (declareMetadataDefinitionTable / declareMetadataTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
-- Rename purchase_order_metadatas after your resource (<resource>_metadatas),
-- one values table per metadata-enabled resource.
CREATE TABLE "metadata_definitions" (
  "id" text PRIMARY KEY,
  "resource" text NOT NULL,
  "name" text NOT NULL,
  "label" text NOT NULL,
  "type" text NOT NULL,
  "options" jsonb NULL,
  "default_value" text NULL,
  "placeholder" text NULL,
  "description" text NULL,
  "required" boolean NULL,
  "position" integer NULL,
  "tenant_id" text NOT NULL DEFAULT ''
);
CREATE INDEX "metadata_definitions_resource_tenant_idx" ON "metadata_definitions" ("resource", "tenant_id");
CREATE UNIQUE INDEX "metadata_definitions_resource_name_tenant_unique" ON "metadata_definitions" ("resource", "name", "tenant_id");
CREATE TABLE "purchase_order_metadatas" (
  "id" text PRIMARY KEY,
  "record_id" text NOT NULL,
  "tenant_id" text NOT NULL DEFAULT '',
  "values" jsonb NOT NULL,
  "created_at" bigint NOT NULL,
  "updated_at" bigint NOT NULL
);
CREATE UNIQUE INDEX "purchase_order_metadatas_record_tenant_unique" ON "purchase_order_metadatas" ("record_id", "tenant_id");
CREATE INDEX "purchase_order_metadatas_tenant_idx" ON "purchase_order_metadatas" ("tenant_id");
