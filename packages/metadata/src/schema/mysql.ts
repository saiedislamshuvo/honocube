/**
 * MySQL table factory for runtime metadata fields.
 * The single column contract — `schema/mysql.sql` and the docs gist are
 * generated from this factory (scripts/generate-table-gists.mjs).
 */

import { mysqlTable, varchar, text, json, int, boolean, index, uniqueIndex } from "drizzle-orm/mysql-core";

export function declareMetadataFieldTable(name = "metadata_definitions") {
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
    // NOT NULL with '' sentinel for unstamped (legacy/global)
    // definitions, so the unique index below also covers them —
    // NULL tenants would be distinct under a unique index.
    tenantId: varchar("tenant_id", { length: 64 }).notNull().default(""),
  }, (table) => [
    // Definition list: collection + tenant scope (perf B). The
    // collection prefix also serves collection-only lookups.
    index(`${name}_collection_tenant_idx`).on(table.collection, table.tenantId),
    uniqueIndex(`${name}_collection_name_tenant_unique`).on(
      table.collection,
      table.name,
      table.tenantId
    ),
  ]);
}

export type MetadataFieldTable = ReturnType<typeof declareMetadataFieldTable>;
