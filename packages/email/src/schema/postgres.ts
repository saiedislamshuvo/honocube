/**
 * PostgreSQL table factory for email templates.
 * The single column contract — `schema/postgres.sql` and the docs gist
 * are generated from this factory (scripts/generate-table-gists.mjs).
 *
 * `layout_id` is an external reference, not a foreign key: layouts
 * are operator-owned (code/config, `EmailLayout` in contracts), so
 * Honocube ships no layouts table and never validates the id against
 * one. Resolve it in your render path (or pass `defaultLayout`).
 */

import { pgTable, text, boolean, bigint, jsonb, index } from "drizzle-orm/pg-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareEmailTemplateTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("email_templates", nameOrOptions, options);
  return pgTable(name, {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    category: text("category").notNull(),
    subject: text("subject").notNull(),
    previewText: text("preview_text"),
    bodyHtml: text("body_html").notNull(),
    bodyText: text("body_text"),
    locale: text("locale"),
    translations: jsonb("translations"),
    tokens: jsonb("tokens"),
    senderName: text("sender_name"),
    senderEmail: text("sender_email"),
    replyTo: text("reply_to"),
    // External reference to an operator-owned layout; no layouts table.
    layoutId: text("layout_id"),
    active: boolean("active").notNull().default(true),
    tenantId: text("tenant_id"),
    // Epoch milliseconds: bigint mode-number (int32 would overflow).
    createdAt: bigint("created_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }),
  }, (table) => [
    // Template list: tenant + category/locale filters (perf B).
    index(`${name}_tenant_category_locale_idx`).on(table.tenantId, table.category, table.locale),
  ]);
}

export type EmailTemplateTable = ReturnType<typeof declareEmailTemplateTable>;
