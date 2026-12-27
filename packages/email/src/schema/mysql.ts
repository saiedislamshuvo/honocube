/**
 * MySQL table factory for email templates.
 * The single column contract — `schema/mysql.sql` and the docs gist
 * are generated from this factory (scripts/generate-table-gists.mjs).
 * Indexed/key strings are varchar (never TEXT PRIMARY KEY); bodies
 * are mediumtext.
 *
 * `layout_id` is an external reference, not a foreign key: layouts
 * are operator-owned (code/config, `EmailLayout` in contracts), so
 * Honocube ships no layouts table and never validates the id.
 */

import {
  mysqlTable,
  varchar,
  text,
  mediumtext,
  boolean,
  bigint,
  json,
  index,
} from "drizzle-orm/mysql-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareEmailTemplateTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("email_templates", nameOrOptions, options);
  return mysqlTable(name, {
    id: varchar("id", { length: 64 }).primaryKey(),
    name: varchar("name", { length: 191 }).notNull(),
    description: text("description"),
    category: varchar("category", { length: 64 }).notNull(),
    subject: text("subject").notNull(),
    previewText: text("preview_text"),
    bodyHtml: mediumtext("body_html").notNull(),
    bodyText: mediumtext("body_text"),
    locale: varchar("locale", { length: 32 }),
    translations: json("translations"),
    tokens: json("tokens"),
    senderName: varchar("sender_name", { length: 191 }),
    senderEmail: varchar("sender_email", { length: 191 }),
    replyTo: varchar("reply_to", { length: 191 }),
    // External reference to an operator-owned layout; no layouts table.
    layoutId: varchar("layout_id", { length: 64 }),
    active: boolean("active").notNull().default(true),
    tenantId: varchar("tenant_id", { length: 64 }),
    // Epoch milliseconds: bigint mode-number (int32 would overflow).
    createdAt: bigint("created_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }),
  }, (table) => [
    // Template list: tenant + category/locale filters (perf B).
    index(`${name}_tenant_category_locale_idx`).on(table.tenantId, table.category, table.locale),
  ]);
}

export type EmailTemplateTable = ReturnType<typeof declareEmailTemplateTable>;
