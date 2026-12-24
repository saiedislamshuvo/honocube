-- Generated from @honocube/custom-fields/schema/postgres (declareCustomFieldTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates this table.
CREATE TABLE "custom_fields" (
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
CREATE INDEX "custom_fields_collection_tenant_idx" ON "custom_fields" ("collection", "tenant_id");
CREATE UNIQUE INDEX "custom_fields_collection_name_tenant_unique" ON "custom_fields" ("collection", "name", "tenant_id");
