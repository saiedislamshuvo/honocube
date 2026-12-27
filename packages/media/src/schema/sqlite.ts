/**
 * SQLite / Cloudflare D1 table factory for media asset metadata.
 * The single column contract — `schema/sqlite.sql` and the docs gist
 * are generated from this factory (scripts/generate-table-gists.mjs).
 * Attachments are deliberately not a table here yet — `collection`/
 * `record_id` carry the link (Phase 3 scope).
 */

import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareMediaAssetTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("media_assets", nameOrOptions, options);
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    size: integer("size").notNull().default(0),
    url: text("url").notNull(),
    path: text("path"),
    storageKey: text("storage_key"),
    isPrivate: integer("is_private", { mode: "boolean" }).notNull().default(false),
    checksum: text("checksum"),
    recordId: text("record_id"),
    collection: text("collection"),
    tenantId: text("tenant_id"),
    createdAt: text("created_at"),
    updatedAt: text("updated_at"),
  }, (table) => [
    // Asset list: tenant + collection/record filters (perf B); the
    // collection/record index serves system-scope collection lookups.
    index(`${name}_tenant_collection_record_idx`).on(table.tenantId, table.collection, table.recordId),
    index(`${name}_record_idx`).on(table.collection, table.recordId),
  ]);
}

export type MediaAssetTable = ReturnType<typeof declareMediaAssetTable>;
