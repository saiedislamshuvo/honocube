-- Generated from @honocube/email/schema/sqlite (declareEmailTemplateTable).
CREATE TABLE IF NOT EXISTS email_templates (
  id TEXT PRIMARY KEY, category TEXT, subject TEXT NOT NULL, preheader TEXT,
  html TEXT, text TEXT, locale TEXT, layout_id TEXT, updated_at TEXT
);
