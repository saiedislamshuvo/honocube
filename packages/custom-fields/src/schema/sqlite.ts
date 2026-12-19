/**
 * SQLite / Cloudflare D1 table factory for runtime custom fields.
 * The single column contract — `schema/sqlite.sql` is generated from this.
 */

import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";

export function declareCustomFieldTable(name = "custom_fields") {
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    collection: text("collection").notNull(),
    name: text("name").notNull(),
    label: text("label").notNull(),
    type: text("type").notNull(),
    options: text("options"), // JSON array of allowed select options
    defaultValue: text("default_value"),
    placeholder: text("placeholder"),
    description: text("description"),
    required: integer("required", { mode: "boolean" }),
    position: integer("position"),
    tenantId: text("tenant_id"),
  }, (table) => [
    // Definition list: collection + tenant scope (perf B). The
    // collection prefix also serves collection-only lookups.
    index(`${name}_collection_tenant_idx`).on(table.collection, table.tenantId),
  ]);
}
