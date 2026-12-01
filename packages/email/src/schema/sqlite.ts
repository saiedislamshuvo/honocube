/**
 * SQLite table factory for email templates.
 * The single column contract — `schema/sqlite.sql` is generated from this.
 */

import { sqliteTable, text } from "drizzle-orm/sqlite-core";

export function declareEmailTemplateTable(name = "email_templates") {
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    category: text("category"),
    subject: text("subject").notNull(),
    preheader: text("preheader"),
    bodyHtml: text("body_html"),
    bodyText: text("body_text"),
    locale: text("locale"),
    layoutId: text("layout_id"),
    updatedAt: text("updated_at"),
  });
}
