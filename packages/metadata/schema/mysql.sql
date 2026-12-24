-- Generated from @honocube/metadata/schema/mysql (declareMetadataFieldTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates this table.
CREATE TABLE `metadata_definitions` (
  `id` varchar(64) PRIMARY KEY,
  `collection` varchar(191) NOT NULL,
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
CREATE INDEX `metadata_definitions_collection_tenant_idx` ON `metadata_definitions` (`collection`, `tenant_id`);
CREATE UNIQUE INDEX `metadata_definitions_collection_name_tenant_unique` ON `metadata_definitions` (`collection`, `name`, `tenant_id`);
