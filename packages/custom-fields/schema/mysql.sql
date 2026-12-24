-- Generated from @honocube/custom-fields/schema/mysql (declareCustomFieldTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates this table.
CREATE TABLE `custom_fields` (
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
CREATE INDEX `custom_fields_collection_tenant_idx` ON `custom_fields` (`collection`, `tenant_id`);
CREATE UNIQUE INDEX `custom_fields_collection_name_tenant_unique` ON `custom_fields` (`collection`, `name`, `tenant_id`);
