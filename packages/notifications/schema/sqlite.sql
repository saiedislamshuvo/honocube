-- Generated from @honocube/notifications/schema/sqlite (declareNotificationTable / declareNotificationRuleTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
CREATE TABLE "notifications" (
  "id" text PRIMARY KEY,
  "recipient_id" text NOT NULL,
  "rule_id" text NULL,
  "title" text NOT NULL,
  "body" text NOT NULL,
  "severity" text NOT NULL DEFAULT 'info',
  "resource" text NULL,
  "record_id" text NULL,
  "data" text NULL,
  "read" integer NOT NULL DEFAULT false,
  "created_at" integer NOT NULL,
  "tenant_id" text NULL
);
CREATE INDEX "notifications_tenant_recipient_read_created_idx" ON "notifications" ("tenant_id", "recipient_id", "read", "created_at");
CREATE TABLE "notification_rules" (
  "id" text PRIMARY KEY,
  "name" text NOT NULL,
  "description" text NULL,
  "enabled" integer NOT NULL DEFAULT true,
  "resource" text NOT NULL,
  "event" text NULL,
  "conditions" text NULL,
  "audience" text NOT NULL,
  "match_all" integer NULL,
  "template" text NOT NULL,
  "channels" text NOT NULL,
  "tenant_id" text NULL
);
CREATE INDEX "notification_rules_resource_enabled_idx" ON "notification_rules" ("resource", "enabled");
