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
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareMetadataDefinitionTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("metadata_definitions", nameOrOptions, options);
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
  return pgTable(name, {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull().default(""),
    name: text("name").notNull(),
    label: text("label").notNull(),
    pluralLabel: text("plural_label"),
    fields: jsonb("fields").notNull(), // JSON CustomObjectField[]
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  }, (table) => [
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
  return pgTable(name, {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull().default(""),
    objectName: text("object_name").notNull(),
    values: jsonb("values").notNull(),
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
  return pgTable(name, {
    tenantId: text("tenant_id").notNull().default(""),
    key: text("key").notNull(),
    value: text("value").notNull(), // JSON-encoded SettingValue
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  }, (table) => [
    uniqueIndex(`${name}_tenant_key_unique`).on(table.tenantId, table.key),
  ]);
}

export type SettingsTable = ReturnType<typeof declareSettingsTable>;
