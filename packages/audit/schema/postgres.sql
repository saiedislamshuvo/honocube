-- Generated from @honocube/audit/schema/postgres (declareAuditTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates this table.
CREATE TABLE "audit_logs" (
  "id" text PRIMARY KEY,
  "resource" text NOT NULL,
  "record_id" text NOT NULL,
  "action" text NOT NULL,
  "actor_id" text NULL,
  "impersonator_id" text NULL,
  "source" text NULL,
  "tenant_id" text NULL,
  "diff" jsonb NULL,
  "old_data" jsonb NULL,
  "new_data" jsonb NULL,
  "metadata" jsonb NULL,
  "ip" text NULL,
  "user_agent" text NULL,
  "timestamp" timestamptz NOT NULL
);
CREATE INDEX "audit_logs_tenant_record_timestamp_idx" ON "audit_logs" ("tenant_id", "resource", "record_id", "timestamp");
CREATE INDEX "audit_logs_record_idx" ON "audit_logs" ("resource", "record_id");
CREATE INDEX "audit_logs_timestamp_idx" ON "audit_logs" ("timestamp");
