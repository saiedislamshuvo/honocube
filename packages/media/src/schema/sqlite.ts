/**
 * SQLite table factory for media asset metadata.
 * The single column contract — `schema/sqlite.sql` is generated from this.
 */

import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";

export function declareMediaAssetTable(name = "media_assets") {
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    size: integer("size").notNull().default(0),
    url: text("url").notNull(),
    path: text("path"),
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
