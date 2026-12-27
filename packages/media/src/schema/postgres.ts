/**
 * PostgreSQL table factory for media asset metadata.
 * The single column contract — `schema/postgres.sql` and the docs gist
 * are generated from this factory (scripts/generate-table-gists.mjs).
 * Attachments (record <-> asset links) are deliberately not a table
 * here yet — `collection`/`record_id` carry the link (Phase 3 scope).
 */

import { pgTable, text, bigint, boolean, timestamp, index } from "drizzle-orm/pg-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareMediaAssetTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("media_assets", nameOrOptions, options);
  return pgTable(name, {
    id: text("id").primaryKey(),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    // Byte size: bigint mode-number (files pass 2 GiB).
    size: bigint("size", { mode: "number" }).notNull().default(0),
    url: text("url").notNull(),
    path: text("path"),
    storageKey: text("storage_key"),
    isPrivate: boolean("is_private").notNull().default(false),
    checksum: text("checksum"),
    recordId: text("record_id"),
    collection: text("collection"),
    tenantId: text("tenant_id"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }),
  }, (table) => [
    // Asset list: tenant + collection/record filters (perf B); the
    // collection/record index serves system-scope collection lookups.
    index(`${name}_tenant_collection_record_idx`).on(table.tenantId, table.collection, table.recordId),
    index(`${name}_record_idx`).on(table.collection, table.recordId),
  ]);
}

export type MediaAssetTable = ReturnType<typeof declareMediaAssetTable>;
