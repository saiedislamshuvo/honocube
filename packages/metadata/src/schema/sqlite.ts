/**
 * SQLite / Cloudflare D1 table factories for metadata.
 * The single column contract — `schema/sqlite.sql` and the docs gist are
 * generated from these factories (scripts/generate-table-gists.mjs).
 *
 * Two tables: the shared definitions table, and one values table per
 * metadata-enabled resource. The developer names the values table
 * after their resource (`purchase_order_metadatas`) and owns the
 * migration — Honocube never creates either table.
 */

import { sqliteTable, text, integer, index, uniqueIndex } from "drizzle-orm/sqlite-core";

export function declareMetadataDefinitionTable(name = "metadata_definitions") {
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    resource: text("resource").notNull(),
    name: text("name").notNull(),
    label: text("label").notNull(),
    type: text("type").notNull(),
    options: text("options"), // JSON array of allowed select options
    defaultValue: text("default_value"), // JSON-encoded, type-preserving
    placeholder: text("placeholder"),
    description: text("description"),
    required: integer("required", { mode: "boolean" }),
    position: integer("position"),
  }, (table) => [
    // Definition list by resource. Definitions are shared across
    // tenants — there is deliberately no tenant column here.
    index(`${name}_resource_idx`).on(table.resource),
    // One definition per (resource, name), shared by all tenants:
    // duplicates would both apply to write validation.
    uniqueIndex(`${name}_resource_name_unique`).on(table.resource, table.name),
  ]);
}

/**
 * Values table for ONE resource — the name is required and is yours
 * to choose, conventionally `<resource>_metadatas`
 * (e.g. `declareMetadataTable("purchase_order_metadatas")`). One row
 * per (record, tenant) holding the JSON values object; values are
 * validated against the definitions at write time and are not core
 * reporting data.
 */
export function declareMetadataTable(name: string) {
  if (!name) {
    throw new Error(
      'declareMetadataTable: table name is required — name it after your resource, e.g. declareMetadataTable("purchase_order_metadatas").'
    );
  }
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    recordId: text("record_id").notNull(),
    tenantId: text("tenant_id").notNull().default(""),
    values: text("values").notNull(), // JSON values object
    createdAt: integer("created_at").notNull(), // epoch milliseconds
    updatedAt: integer("updated_at").notNull(), // epoch milliseconds
  }, (table) => [
    uniqueIndex(`${name}_record_tenant_unique`).on(table.recordId, table.tenantId),
    index(`${name}_tenant_idx`).on(table.tenantId),
  ]);
}

export type MetadataDefinitionTable = ReturnType<typeof declareMetadataDefinitionTable>;
export type MetadataTable = ReturnType<typeof declareMetadataTable>;
