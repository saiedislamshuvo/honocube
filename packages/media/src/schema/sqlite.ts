/**
 * SQLite table factory for media asset metadata.
 * The single column contract — `schema/sqlite.sql` is generated from this.
 */

import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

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
  });
}
