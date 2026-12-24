-- Generated from @honocube/email/schema/mysql (declareEmailTemplateTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
CREATE TABLE `email_templates` (
  `id` varchar(64) PRIMARY KEY,
  `name` varchar(191) NOT NULL,
  `description` text NULL,
  `category` varchar(64) NOT NULL,
  `subject` text NOT NULL,
  `preview_text` text NULL,
  `body_html` mediumtext NOT NULL,
  `body_text` mediumtext NULL,
  `locale` varchar(32) NULL,
  `translations` json NULL,
  `tokens` json NULL,
  `sender_name` varchar(191) NULL,
  `sender_email` varchar(191) NULL,
  `reply_to` varchar(191) NULL,
  `layout_id` varchar(64) NULL,
  `active` boolean NOT NULL DEFAULT true,
  `tenant_id` varchar(64) NULL,
  `created_at` bigint NULL,
  `updated_at` bigint NULL
);
CREATE INDEX `email_templates_tenant_category_locale_idx` ON `email_templates` (`tenant_id`, `category`, `locale`);
