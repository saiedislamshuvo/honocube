/**
 * PostgreSQL table factory for runtime custom fields.
 * The single column contract — `schema/postgres.sql` is generated from this.
 */

import { pgTable, text, integer, jsonb, boolean, index } from "drizzle-orm/pg-core";

export function declareCustomFieldTable(name = "custom_fields") {
  return pgTable(name, {
    id: text("id").primaryKey(),
    collection: text("collection").notNull(),
    name: text("name").notNull(),
    label: text("label").notNull(),
    type: text("type").notNull(),
    options: jsonb("options"),
    defaultValue: text("default_value"),
    placeholder: text("placeholder"),
    description: text("description"),
    required: boolean("required"),
    position: integer("position"),
    tenantId: text("tenant_id"),
  }, (table) => [
    // Definition list: collection + tenant scope (perf B). The
    // collection prefix also serves collection-only lookups.
    index(`${name}_collection_tenant_idx`).on(table.collection, table.tenantId),
  ]);
}
