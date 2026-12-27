/**
 * PostgreSQL table factories for metadata.
 * The single column contract — `schema/postgres.sql` and the docs gist are
 * generated from these factories (scripts/generate-table-gists.mjs).
 *
 * Two tables: the definitions table, and one values table per
 * metadata-enabled resource. The developer names the values table
 * after their resource (`purchase_order_metadatas`) and owns the
 * migration — Honocube never creates either table.
 */

import { pgTable, text, integer, jsonb, boolean, bigint, index, uniqueIndex } from "drizzle-orm/pg-core";

export function declareMetadataDefinitionTable(name = "metadata_definitions") {
  return pgTable(name, {
    id: text("id").primaryKey(),
    // '' = shared (or plain, tenancy disabled); tenant id = own.
    tenantId: text("tenant_id").notNull().default(""),
    resource: text("resource").notNull(),
    name: text("name").notNull(),
    label: text("label").notNull(),
    type: text("type").notNull(),
    options: jsonb("options"),
    defaultValue: text("default_value"), // JSON-encoded, type-preserving
    placeholder: text("placeholder"),
    description: text("description"),
    required: boolean("required"),
    position: integer("position"),
  }, (table) => [
    index(`${name}_tenant_resource_idx`).on(table.tenantId, table.resource),
    uniqueIndex(`${name}_tenant_resource_name_unique`).on(
      table.tenantId,
      table.resource,
      table.name
    ),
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
  return pgTable(name, {
    id: text("id").primaryKey(),
    recordId: text("record_id").notNull(),
    tenantId: text("tenant_id").notNull().default(""),
    values: jsonb("values").notNull(),
    // Epoch milliseconds: bigint mode-number (int32 would overflow).
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  }, (table) => [
    uniqueIndex(`${name}_record_tenant_unique`).on(table.recordId, table.tenantId),
    index(`${name}_tenant_idx`).on(table.tenantId),
  ]);
}

export type MetadataDefinitionTable = ReturnType<typeof declareMetadataDefinitionTable>;
export type MetadataTable = ReturnType<typeof declareMetadataTable>;
