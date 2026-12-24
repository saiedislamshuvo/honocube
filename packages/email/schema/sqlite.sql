-- Generated from @honocube/email/schema/sqlite (declareEmailTemplateTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
CREATE TABLE "email_templates" (
  "id" text PRIMARY KEY,
  "name" text NOT NULL,
  "description" text NULL,
  "category" text NOT NULL,
  "subject" text NOT NULL,
  "preview_text" text NULL,
  "body_html" text NOT NULL,
  "body_text" text NULL,
  "locale" text NULL,
  "translations" text NULL,
  "tokens" text NULL,
  "sender_name" text NULL,
  "sender_email" text NULL,
  "reply_to" text NULL,
  "layout_id" text NULL,
  "active" integer NOT NULL DEFAULT true,
  "tenant_id" text NULL,
  "created_at" integer NULL,
  "updated_at" integer NULL
);
CREATE INDEX "email_templates_tenant_category_locale_idx" ON "email_templates" ("tenant_id", "category", "locale");
