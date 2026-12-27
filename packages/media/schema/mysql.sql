-- Generated from @honocube/media/schema/mysql (declareMediaAssetTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
CREATE TABLE `media_assets` (
  `id` varchar(64) PRIMARY KEY,
  `filename` text NOT NULL,
  `mime_type` varchar(128) NOT NULL,
  `size` bigint NOT NULL DEFAULT 0,
  `url` text NOT NULL,
  `path` text NULL,
  `storage_key` text NULL,
  `is_private` boolean NOT NULL DEFAULT false,
  `checksum` varchar(128) NULL,
  `record_id` varchar(64) NULL,
  `collection` varchar(191) NULL,
  `tenant_id` varchar(64) NULL,
  `created_at` datetime(3) NULL,
  `updated_at` datetime(3) NULL
);
CREATE INDEX `media_assets_tenant_collection_record_idx` ON `media_assets` (`tenant_id`, `collection`, `record_id`);
CREATE INDEX `media_assets_record_idx` ON `media_assets` (`collection`, `record_id`);
