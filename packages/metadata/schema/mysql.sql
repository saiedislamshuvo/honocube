-- Generated from @honocube/metadata/schema/mysql (declareMetadataDefinitionTable / declareMetadataTable / declareCustomObjectTable / declareCustomRecordTable / declareSettingsTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
-- Rename purchase_order_metadatas after your resource (<resource>_metadatas),
-- one values table per metadata-enabled resource. custom_objects /
-- custom_records are only needed when custom objects are opted in;
-- settings only when a settings store is opted in.
CREATE TABLE `metadata_definitions` (
  `id` varchar(64) PRIMARY KEY,
  `tenant_id` varchar(64) NOT NULL DEFAULT '',
  `resource` varchar(191) NOT NULL,
  `name` varchar(191) NOT NULL,
  `label` varchar(191) NOT NULL,
  `type` varchar(32) NOT NULL,
  `options` json NULL,
  `default_value` text NULL,
  `placeholder` varchar(255) NULL,
  `description` text NULL,
  `required` boolean NULL,
  `position` int NULL
);
CREATE INDEX `metadata_definitions_tenant_resource_idx` ON `metadata_definitions` (`tenant_id`, `resource`);
CREATE UNIQUE INDEX `metadata_definitions_tenant_resource_name_unique` ON `metadata_definitions` (`tenant_id`, `resource`, `name`);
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
CREATE TABLE `custom_objects` (
  `id` varchar(64) PRIMARY KEY,
  `tenant_id` varchar(64) NOT NULL DEFAULT '',
  `name` varchar(191) NOT NULL,
  `label` varchar(191) NOT NULL,
  `plural_label` varchar(191) NULL,
  `fields` json NOT NULL,
  `created_at` bigint NOT NULL,
  `updated_at` bigint NOT NULL
);
CREATE UNIQUE INDEX `custom_objects_tenant_name_unique` ON `custom_objects` (`tenant_id`, `name`);
CREATE TABLE `custom_records` (
  `id` varchar(64) PRIMARY KEY,
  `tenant_id` varchar(64) NOT NULL DEFAULT '',
  `object_name` varchar(191) NOT NULL,
  `values` json NOT NULL,
  `created_at` bigint NOT NULL,
  `updated_at` bigint NOT NULL
);
CREATE INDEX `custom_records_tenant_object_idx` ON `custom_records` (`tenant_id`, `object_name`);
CREATE INDEX `custom_records_object_idx` ON `custom_records` (`object_name`);
CREATE TABLE `settings` (
  `tenant_id` varchar(64) NOT NULL DEFAULT '',
  `key` varchar(191) NOT NULL,
  `value` text NOT NULL,
  `updated_at` bigint NOT NULL
);
CREATE UNIQUE INDEX `settings_tenant_key_unique` ON `settings` (`tenant_id`, `key`);
