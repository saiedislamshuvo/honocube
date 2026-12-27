/**
 * SQLite / Cloudflare D1 table factories for metadata.
 * The single column contract — `schema/sqlite.sql` and the docs gist are
 * generated from these factories (scripts/generate-table-gists.mjs).
 *
 * Two tables: the definitions table, and one values table per
 * metadata-enabled resource. The developer names the values table
 * after their resource (`purchase_order_metadatas`) and owns the
 * migration — Honocube never creates either table.
 */

import { sqliteTable, text, integer, index, uniqueIndex } from "drizzle-orm/sqlite-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareMetadataDefinitionTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("metadata_definitions", nameOrOptions, options);
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    // '' = shared definition (or plain definition when tenancy is
    // not enabled); a tenant id = that tenant's own definition,
    // shadowing the shared (resource, name) for that tenant only.
    tenantId: text("tenant_id").notNull().default(""),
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
    // Effective-definition list for one tenant (shared + own).
    index(`${name}_tenant_resource_idx`).on(table.tenantId, table.resource),
    // One definition per (tenant, resource, name): the shared set
    // (tenant_id '') and each tenant may each define a field; a
    // tenant's definition shadows the shared one for that tenant.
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

/**
 * Custom-object definitions table (opt-in: only when custom-object
 * stores are passed to the plugin). One row per (tenant, name):
 * `tenant_id ''` is a shared object (or a plain object when tenancy
 * is not enabled); a tenant id is that tenant's own, shadowing the
 * shared object with the same name for that tenant only. `fields`
 * is the JSON field-definition array.
 */
export function declareCustomObjectTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("custom_objects", nameOrOptions, options);
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull().default(""),
    name: text("name").notNull(),
    label: text("label").notNull(),
    pluralLabel: text("plural_label"),
    fields: text("fields").notNull(), // JSON CustomObjectField[]
    createdAt: integer("created_at").notNull(), // epoch milliseconds
    updatedAt: integer("updated_at").notNull(), // epoch milliseconds
  }, (table) => [
    uniqueIndex(`${name}_tenant_name_unique`).on(table.tenantId, table.name),
  ]);
}

/**
 * Custom-object records table: one generic table for every object,
 * one JSON values object per record. Records belong to the writing
 * tenant (`tenant_id ''` = plain record when tenancy is not
 * enabled); a shared object never means shared records.
 */
export function declareCustomRecordTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("custom_records", nameOrOptions, options);
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull().default(""),
    objectName: text("object_name").notNull(),
    values: text("values").notNull(), // JSON values object
    createdAt: integer("created_at").notNull(), // epoch milliseconds
    updatedAt: integer("updated_at").notNull(), // epoch milliseconds
  }, (table) => [
    // The access path: one tenant's records of one object.
    index(`${name}_tenant_object_idx`).on(table.tenantId, table.objectName),
    // Operator delete guard: any tenant's records of one object.
    index(`${name}_object_idx`).on(table.objectName),
  ]);
}

export type CustomObjectTable = ReturnType<typeof declareCustomObjectTable>;
export type CustomRecordTable = ReturnType<typeof declareCustomRecordTable>;

/**
 * Tenant settings / singleton table (opt-in: only when a settings
 * store is passed). One row per (tenant, key); `tenant_id ''` is the
 * single-mode bucket (tenancy not enabled). `value` is JSON-encoded
 * text so the type round-trips (string "BDT", number, boolean, null,
 * object). The developer owns the migration.
 */
export function declareSettingsTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("settings", nameOrOptions, options);
  return sqliteTable(name, {
    tenantId: text("tenant_id").notNull().default(""),
    key: text("key").notNull(),
    value: text("value").notNull(), // JSON-encoded SettingValue
    updatedAt: integer("updated_at").notNull(), // epoch milliseconds
  }, (table) => [
    uniqueIndex(`${name}_tenant_key_unique`).on(table.tenantId, table.key),
  ]);
}

export type SettingsTable = ReturnType<typeof declareSettingsTable>;
