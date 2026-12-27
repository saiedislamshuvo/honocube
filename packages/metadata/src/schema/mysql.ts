/**
 * MySQL table factories for metadata.
 * The single column contract — `schema/mysql.sql` and the docs gist are
 * generated from these factories (scripts/generate-table-gists.mjs).
 *
 * Two tables: the definitions table, and one values table per
 * metadata-enabled resource. The developer names the values table
 * after their resource (`purchase_order_metadatas`) and owns the
 * migration — Honocube never creates either table.
 */

import { mysqlTable, varchar, text, json, int, boolean, bigint, index, uniqueIndex } from "drizzle-orm/mysql-core";

export function declareMetadataDefinitionTable(name = "metadata_definitions") {
  return mysqlTable(name, {
    id: varchar("id", { length: 64 }).primaryKey(),
    // '' = shared (or plain, tenancy disabled); tenant id = own.
    tenantId: varchar("tenant_id", { length: 64 }).notNull().default(""),
    resource: varchar("resource", { length: 191 }).notNull(),
    name: varchar("name", { length: 191 }).notNull(),
    label: varchar("label", { length: 191 }).notNull(),
    type: varchar("type", { length: 32 }).notNull(),
    options: json("options"),
    defaultValue: text("default_value"), // JSON-encoded, type-preserving
    placeholder: varchar("placeholder", { length: 255 }),
    description: text("description"),
    required: boolean("required"),
    position: int("position"),
  }, (table) => [
    index(`${name}_tenant_resource_idx`).on(table.tenantId, table.resource),
    // (64 + 191 + 191) chars fits the utf8mb4 index key limit.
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
  return mysqlTable(name, {
    id: varchar("id", { length: 64 }).primaryKey(),
    recordId: varchar("record_id", { length: 191 }).notNull(),
    tenantId: varchar("tenant_id", { length: 64 }).notNull().default(""),
    values: json("values").notNull(),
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
