-- Generated from @honocube/metadata/schema/mysql (declareMetadataDefinitionTable / declareMetadataTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
-- Rename purchase_order_metadatas after your resource (<resource>_metadatas),
-- one values table per metadata-enabled resource.
CREATE TABLE `metadata_definitions` (
  `id` varchar(64) PRIMARY KEY,
  `resource` varchar(191) NOT NULL,
  `name` varchar(191) NOT NULL,
  `label` varchar(191) NOT NULL,
  `type` varchar(32) NOT NULL,
  `options` json NULL,
  `default_value` text NULL,
  `placeholder` varchar(255) NULL,
  `description` text NULL,
  `required` boolean NULL,
  `position` int NULL,
  `tenant_id` varchar(64) NOT NULL DEFAULT ''
);
CREATE INDEX `metadata_definitions_resource_tenant_idx` ON `metadata_definitions` (`resource`, `tenant_id`);
CREATE UNIQUE INDEX `metadata_definitions_resource_name_tenant_unique` ON `metadata_definitions` (`resource`, `name`, `tenant_id`);
CREATE TABLE `purchase_order_metadatas` (
  `id` varchar(64) PRIMARY KEY,
  `record_id` varchar(191) NOT NULL,
  `tenant_id` varchar(64) NOT NULL DEFAULT '',
  `values` json NOT NULL,
  `created_at` bigint NOT NULL,
  `updated_at` bigint NOT NULL
);
CREATE UNIQUE INDEX `purchase_order_metadatas_record_tenant_unique` ON `purchase_order_metadatas` (`record_id`, `tenant_id`);
CREATE INDEX `purchase_order_metadatas_tenant_idx` ON `purchase_order_metadatas` (`tenant_id`);
