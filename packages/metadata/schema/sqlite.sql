-- Generated from @honocube/metadata/schema/sqlite (declareMetadataDefinitionTable / declareMetadataTable / declareCustomObjectTable / declareCustomRecordTable / declareSettingsTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
-- Rename purchase_order_metadatas after your resource (<resource>_metadatas),
-- one values table per metadata-enabled resource. custom_objects /
-- custom_records are only needed when custom objects are opted in;
-- settings only when a settings store is opted in.
CREATE TABLE "metadata_definitions" (
  "id" text PRIMARY KEY,
  "tenant_id" text NOT NULL DEFAULT '',
  "resource" text NOT NULL,
  "name" text NOT NULL,
  "label" text NOT NULL,
  "type" text NOT NULL,
  "options" text NULL,
  "default_value" text NULL,
  "placeholder" text NULL,
  "description" text NULL,
  "required" integer NULL,
  "position" integer NULL
);
CREATE INDEX "metadata_definitions_tenant_resource_idx" ON "metadata_definitions" ("tenant_id", "resource");
CREATE UNIQUE INDEX "metadata_definitions_tenant_resource_name_unique" ON "metadata_definitions" ("tenant_id", "resource", "name");
CREATE TABLE "purchase_order_metadatas" (
  "id" text PRIMARY KEY,
  "record_id" text NOT NULL,
  "tenant_id" text NOT NULL DEFAULT '',
  "values" text NOT NULL,
  "created_at" integer NOT NULL,
  "updated_at" integer NOT NULL
);
CREATE UNIQUE INDEX "purchase_order_metadatas_record_tenant_unique" ON "purchase_order_metadatas" ("record_id", "tenant_id");
CREATE INDEX "purchase_order_metadatas_tenant_idx" ON "purchase_order_metadatas" ("tenant_id");
CREATE TABLE "custom_objects" (
  "id" text PRIMARY KEY,
  "tenant_id" text NOT NULL DEFAULT '',
  "name" text NOT NULL,
  "label" text NOT NULL,
  "plural_label" text NULL,
  "fields" text NOT NULL,
  "created_at" integer NOT NULL,
  "updated_at" integer NOT NULL
);
CREATE UNIQUE INDEX "custom_objects_tenant_name_unique" ON "custom_objects" ("tenant_id", "name");
CREATE TABLE "custom_records" (
  "id" text PRIMARY KEY,
  "tenant_id" text NOT NULL DEFAULT '',
  "object_name" text NOT NULL,
  "values" text NOT NULL,
  "created_at" integer NOT NULL,
  "updated_at" integer NOT NULL
);
CREATE INDEX "custom_records_tenant_object_idx" ON "custom_records" ("tenant_id", "object_name");
CREATE INDEX "custom_records_object_idx" ON "custom_records" ("object_name");
CREATE TABLE "settings" (
  "tenant_id" text NOT NULL DEFAULT '',
  "key" text NOT NULL,
  "value" text NOT NULL,
  "updated_at" integer NOT NULL
);
CREATE UNIQUE INDEX "settings_tenant_key_unique" ON "settings" ("tenant_id", "key");
