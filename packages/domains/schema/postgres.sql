-- Generated from @honocube/domains/schema/postgres (declareTenantDomainTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
CREATE TABLE "tenant_domains" (
  "id" text PRIMARY KEY,
  "domain" text NOT NULL,
  "tenant_id" text NOT NULL,
  "type" text NOT NULL,
  "status" text NOT NULL,
  "is_primary" boolean NOT NULL DEFAULT false,
  "verification_token" text NOT NULL,
  "dns_records" jsonb NOT NULL,
  "ssl_status" text NOT NULL,
  "verified_at" timestamptz NULL,
  "created_at" timestamptz NOT NULL,
  "updated_at" timestamptz NOT NULL,
  "host_provider" text NULL,
  "host_id" text NULL,
  "host_status" text NULL,
  "error" text NULL
);
CREATE UNIQUE INDEX "tenant_domains_domain_unique" ON "tenant_domains" ("domain");
CREATE INDEX "tenant_domains_tenant_idx" ON "tenant_domains" ("tenant_id");
