/**
 * SQLite / Cloudflare D1 table factory for email templates.
 * The single column contract — `schema/sqlite.sql` and the docs gist
 * are generated from this factory (scripts/generate-table-gists.mjs).
 *
 * `layout_id` is an external reference, not a foreign key: layouts
 * are operator-owned (code/config, `EmailLayout` in contracts), so
 * Honocube ships no layouts table and never validates the id.
 * `created_at`/`updated_at` are epoch milliseconds (64-bit here).
 */
import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareEmailTemplateTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("email_templates", nameOrOptions, options);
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

export type EmailTemplateTable = ReturnType<typeof declareEmailTemplateTable>;
