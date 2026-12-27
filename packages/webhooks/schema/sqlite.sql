-- Generated from @honocube/webhooks/schema/sqlite (declare*Table factories)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
CREATE TABLE "webhook_outboxeses" (
  "id" text PRIMARY KEY,
  "resource" text NOT NULL,
  "record_id" text NOT NULL,
  "event" text NOT NULL,
  "payload" text NULL,
  "headers" text NULL,
  "tenant_id" text NULL,
  "status" text NOT NULL DEFAULT 'pending',
  "attempts" integer NOT NULL DEFAULT 0,
  "last_error" text NULL,
  "next_retry_at" text NULL,
  "created_at" text NOT NULL,
  "updated_at" text NULL
);
CREATE INDEX "webhook_outboxeses_status_retry_idx" ON "webhook_outboxeses" ("status", "next_retry_at");
CREATE TABLE "webhook_deliveries" (
  "id" text PRIMARY KEY,
  "outbox_id" text NULL,
  "endpoint_url" text NOT NULL,
  "event" text NOT NULL,
  "attempt" integer NOT NULL DEFAULT 1,
  "status_code" integer NULL,
  "duration_ms" integer NOT NULL DEFAULT 0,
  "error" text NULL,
  "request_headers" text NULL,
  "request_payload" text NULL,
  "response_body" text NULL,
  "tenant_id" text NULL,
  "timestamp" text NOT NULL
);
CREATE INDEX "webhook_deliveries_tenant_timestamp_idx" ON "webhook_deliveries" ("tenant_id", "timestamp");
CREATE TABLE "webhook_endpoints" (
  "id" text PRIMARY KEY,
  "name" text NULL,
  "description" text NULL,
  "url" text NOT NULL,
  "secret" text NOT NULL,
  "events" text NULL,
  "headers" text NULL,
  "enabled" integer NOT NULL DEFAULT true,
  "tenant_id" text NULL,
  "created_at" text NULL,
  "updated_at" text NULL
);
CREATE INDEX "webhook_endpoints_tenant_idx" ON "webhook_endpoints" ("tenant_id");
