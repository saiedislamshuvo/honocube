/**
 * PostgreSQL table factory for runtime metadata fields.
 * The single column contract — `schema/postgres.sql` and the docs gist are
 * generated from this factory (scripts/generate-table-gists.mjs).
 */

import { pgTable, text, integer, jsonb, boolean, index, uniqueIndex } from "drizzle-orm/pg-core";

export function declareMetadataFieldTable(name = "metadata_definitions") {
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
    // NOT NULL with '' sentinel for unstamped (legacy/global)
    // definitions, so the unique index below also covers them —
    // NULL tenants would be distinct under a unique index.
    tenantId: text("tenant_id").notNull().default(""),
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
