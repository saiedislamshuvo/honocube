-- Generated from @honocube/audit/schema/postgres (declareAuditTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates this table.
CREATE TABLE "audit_logs" (
  "id" text PRIMARY KEY,
  "resource" text NOT NULL,
  "record_id" text NOT NULL,
  "action" text NOT NULL,
  "actor_id" text,
  "impersonator_id" text,
  "source" text,
  "tenant_id" text,
  "diff" jsonb,
  "old_data" jsonb,
  "new_data" jsonb,
  "metadata" jsonb,
  "ip" text,
  "user_agent" text,
  "timestamp" timestamptz NOT NULL
);
CREATE INDEX "audit_logs_tenant_record_timestamp_idx" ON "audit_logs" ("tenant_id", "resource", "record_id", "timestamp");
CREATE INDEX "audit_logs_record_idx" ON "audit_logs" ("resource", "record_id");
CREATE INDEX "audit_logs_timestamp_idx" ON "audit_logs" ("timestamp");
