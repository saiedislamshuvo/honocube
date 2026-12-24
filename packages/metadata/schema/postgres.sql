-- Generated from @honocube/metadata/schema/postgres (declareMetadataFieldTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates this table.
CREATE TABLE "metadata_definitions" (
  "id" text PRIMARY KEY,
  "collection" text NOT NULL,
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
CREATE INDEX "metadata_definitions_collection_tenant_idx" ON "metadata_definitions" ("collection", "tenant_id");
CREATE UNIQUE INDEX "metadata_definitions_collection_name_tenant_unique" ON "metadata_definitions" ("collection", "name", "tenant_id");
