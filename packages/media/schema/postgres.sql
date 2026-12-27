-- Generated from @honocube/media/schema/postgres (declareMediaAssetTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
CREATE TABLE "media_assets" (
  "id" text PRIMARY KEY,
  "filename" text NOT NULL,
  "mime_type" text NOT NULL,
  "size" bigint NOT NULL DEFAULT 0,
  "url" text NOT NULL,
  "path" text NULL,
  "storage_key" text NULL,
  "is_private" boolean NOT NULL DEFAULT false,
  "checksum" text NULL,
  "record_id" text NULL,
  "collection" text NULL,
  "tenant_id" text NULL,
  "created_at" timestamptz NULL,
  "updated_at" timestamptz NULL
);
CREATE INDEX "media_assets_tenant_collection_record_idx" ON "media_assets" ("tenant_id", "collection", "record_id");
CREATE INDEX "media_assets_record_idx" ON "media_assets" ("collection", "record_id");
