/**
 * MySQL table factory for runtime custom fields.
 * The single column contract — `schema/mysql.sql` is generated from this.
 */

import { mysqlTable, varchar, text, json, int, boolean, index } from "drizzle-orm/mysql-core";

export function declareCustomFieldTable(name = "custom_fields") {
  return mysqlTable(name, {
    id: varchar("id", { length: 64 }).primaryKey(),
    collection: varchar("collection", { length: 191 }).notNull(),
    name: varchar("name", { length: 191 }).notNull(),
    label: varchar("label", { length: 191 }).notNull(),
    type: varchar("type", { length: 32 }).notNull(),
    options: json("options"),
    defaultValue: text("default_value"),
    placeholder: varchar("placeholder", { length: 255 }),
    description: text("description"),
    required: boolean("required"),
    position: int("position"),
    tenantId: varchar("tenant_id", { length: 64 }),
  }, (table) => [
    // Definition list: collection + tenant scope (perf B). The
    // collection prefix also serves collection-only lookups.
    index(`${name}_collection_tenant_idx`).on(table.collection, table.tenantId),
  ]);
}
