/**
 * Canonical SQLite email-template row shape. Complete shared contracts are
 * preserved as JSON where a portable SQL type is not appropriate.
 */
import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";

export function declareEmailTemplateTable(name = "email_templates") {
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    category: text("category").notNull(),
    subject: text("subject").notNull(),
    previewText: text("preview_text"),
    bodyHtml: text("body_html").notNull(),
    bodyText: text("body_text"),
    locale: text("locale"),
    translations: text("translations"), // JSON
    tokens: text("tokens"), // JSON
    senderName: text("sender_name"),
    senderEmail: text("sender_email"),
    replyTo: text("reply_to"),
    layoutId: text("layout_id"),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    tenantId: text("tenant_id"),
    createdAt: integer("created_at"), // epoch milliseconds
    updatedAt: integer("updated_at"), // epoch milliseconds
  }, (table) => [
    // Template list: tenant + category/locale filters (perf B).
    index(`${name}_tenant_category_locale_idx`).on(table.tenantId, table.category, table.locale),
  ]);
}
