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
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareMetadataDefinitionTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("metadata_definitions", nameOrOptions, options);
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
export function declareMetadataTable(name: string, options?: TableNameOptions) {
  // Required-name check first: resolveTableName treats its first
  // argument as a default and would mask a missing name behind a
  // generic identifier error instead of this guidance.
  if (!name) {
    throw new Error(
      'declareMetadataTable: table name is required — name it after your resource, e.g. declareMetadataTable("purchase_order_metadatas").'
    );
  }
  name = resolveTableName(name, options);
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

/**
 * Custom-object definitions table (opt-in: only when custom-object
 * stores are passed to the plugin). One row per (tenant, name):
 * `tenant_id ''` is a shared object (or plain, tenancy disabled);
 * a tenant id is that tenant's own, shadowing the shared object
 * with the same name for that tenant only.
 */
export function declareCustomObjectTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("custom_objects", nameOrOptions, options);
  return mysqlTable(name, {
    id: varchar("id", { length: 64 }).primaryKey(),
    tenantId: varchar("tenant_id", { length: 64 }).notNull().default(""),
    name: varchar("name", { length: 191 }).notNull(),
    label: varchar("label", { length: 191 }).notNull(),
    pluralLabel: varchar("plural_label", { length: 191 }),
    fields: json("fields").notNull(), // JSON CustomObjectField[]
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  }, (table) => [
    // (64 + 191) chars fits the utf8mb4 index key limit.
    uniqueIndex(`${name}_tenant_name_unique`).on(table.tenantId, table.name),
  ]);
}

/**
 * Custom-object records table: one generic table for every object,
 * one JSON values object per record, tenant-scoped.
 */
export function declareCustomRecordTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("custom_records", nameOrOptions, options);
  return mysqlTable(name, {
    id: varchar("id", { length: 64 }).primaryKey(),
    tenantId: varchar("tenant_id", { length: 64 }).notNull().default(""),
    objectName: varchar("object_name", { length: 191 }).notNull(),
    values: json("values").notNull(),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  }, (table) => [
    index(`${name}_tenant_object_idx`).on(table.tenantId, table.objectName),
    index(`${name}_object_idx`).on(table.objectName),
  ]);
}

export type CustomObjectTable = ReturnType<typeof declareCustomObjectTable>;
export type CustomRecordTable = ReturnType<typeof declareCustomRecordTable>;

/**
 * Tenant settings / singleton table (opt-in). One row per
 * (tenant, key); `tenant_id ''` is the single-mode bucket. `value`
 * is JSON-encoded text so the type round-trips.
 */
export function declareSettingsTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("settings", nameOrOptions, options);
  return mysqlTable(name, {
    tenantId: varchar("tenant_id", { length: 64 }).notNull().default(""),
    key: varchar("key", { length: 191 }).notNull(),
    value: text("value").notNull(), // JSON-encoded SettingValue
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  }, (table) => [
    // (64 + 191) chars fits the utf8mb4 index key limit.
    uniqueIndex(`${name}_tenant_key_unique`).on(table.tenantId, table.key),
  ]);
}

export type SettingsTable = ReturnType<typeof declareSettingsTable>;
