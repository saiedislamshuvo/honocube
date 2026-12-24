/**
 * SQLite / Cloudflare D1 table factory for runtime metadata fields.
 * The single column contract — `schema/sqlite.sql` and the docs gist are
 * generated from this factory (scripts/generate-table-gists.mjs).
 */

import { sqliteTable, text, integer, index, uniqueIndex } from "drizzle-orm/sqlite-core";

export function declareMetadataFieldTable(name = "metadata_definitions") {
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
    // NOT NULL with '' sentinel for unstamped (legacy/global)
    // definitions, so the unique index below also covers them —
    // NULL tenants would be distinct under a unique index.
    tenantId: text("tenant_id").notNull().default(""),
  }, (table) => [
    // Definition list: collection + tenant scope (perf B). The
    // collection prefix also serves collection-only lookups.
    index(`${name}_collection_tenant_idx`).on(table.collection, table.tenantId),
    // One definition per (collection, name, tenant): duplicates would
    // both apply to write validation.
    uniqueIndex(`${name}_collection_name_tenant_unique`).on(
      table.collection,
      table.name,
      table.tenantId
    ),
  ]);
}

export type MetadataFieldTable = ReturnType<typeof declareMetadataFieldTable>;
