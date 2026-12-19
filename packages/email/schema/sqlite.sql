-- Generated SQLite DDL matching @honocube/email/schema/sqlite.
-- Timestamps are epoch milliseconds, consistent with EmailTemplate.
CREATE TABLE IF NOT EXISTS email_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  category TEXT NOT NULL,
  subject TEXT NOT NULL,
  preview_text TEXT,
  body_html TEXT NOT NULL,
  body_text TEXT,
  locale TEXT,
  translations TEXT,
  tokens TEXT,
  sender_name TEXT,
  sender_email TEXT,
  reply_to TEXT,
  layout_id TEXT,
  active INTEGER NOT NULL DEFAULT true,
  tenant_id TEXT,
  created_at INTEGER,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS email_templates_tenant_category_locale_idx ON email_templates (tenant_id, category, locale);
