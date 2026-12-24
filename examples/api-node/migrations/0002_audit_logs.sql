-- Audit plugin table: copied from the feature-tables cookbook gist
-- (SQLite) / @honocube/audit/schema/sqlite.sql. You own this
-- migration; Honocube never creates plugin tables.
CREATE TABLE "audit_logs" (
  "id" text PRIMARY KEY,
  "resource" text NOT NULL,
  "record_id" text NOT NULL,
  "action" text NOT NULL,
  "actor_id" text NULL,
  "impersonator_id" text NULL,
  "source" text NULL,
  "tenant_id" text NULL,
  "diff" text NULL,
  "old_data" text NULL,
  "new_data" text NULL,
  "metadata" text NULL,
  "ip" text NULL,
  "user_agent" text NULL,
  "timestamp" text NOT NULL
);
CREATE INDEX "audit_logs_tenant_record_timestamp_idx" ON "audit_logs" ("tenant_id", "resource", "record_id", "timestamp");
CREATE INDEX "audit_logs_record_idx" ON "audit_logs" ("resource", "record_id");
CREATE INDEX "audit_logs_timestamp_idx" ON "audit_logs" ("timestamp");
