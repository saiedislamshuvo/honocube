-- Generated from @honocube/domains/schema/mysql (declareTenantDomainTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
CREATE TABLE `tenant_domains` (
  `id` varchar(64) PRIMARY KEY,
  `domain` varchar(255) NOT NULL,
  `tenant_id` varchar(64) NOT NULL,
  `type` varchar(32) NOT NULL,
  `status` varchar(32) NOT NULL,
  `is_primary` boolean NOT NULL DEFAULT false,
  `verification_token` varchar(191) NOT NULL,
  `dns_records` json NOT NULL,
  `ssl_status` varchar(32) NOT NULL,
  `verified_at` datetime(3) NULL,
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  `host_provider` varchar(64) NULL,
  `host_id` varchar(191) NULL,
  `host_status` varchar(32) NULL,
  `error` text NULL
);
CREATE UNIQUE INDEX `tenant_domains_domain_unique` ON `tenant_domains` (`domain`);
CREATE INDEX `tenant_domains_tenant_idx` ON `tenant_domains` (`tenant_id`);
