/**
 * MySQL table factory for media asset metadata.
 * The single column contract — `schema/mysql.sql` and the docs gist
 * are generated from this factory (scripts/generate-table-gists.mjs).
 * Indexed/key strings are varchar (never TEXT PRIMARY KEY); long
 * values (filename/url/path) are text. Attachments are deliberately
 * not a table here yet — `collection`/`record_id` carry the link.
 * Instant columns are `datetime(3)`, never `timestamp`: the canonical
 * value is a UTC ISO instant, and MySQL TIMESTAMP converts through
 * the session time zone, caps at 2038, and (without fsp) drops
 * milliseconds — all live-verified. DATETIME(3) stores the UTC wall
 * time Drizzle's date-mode mapper writes/reads, ms-exact, to 9999.
 */

import {
  mysqlTable,
  varchar,
  text,
  bigint,
  boolean,
  datetime,
  index,
} from "drizzle-orm/mysql-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareMediaAssetTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("media_assets", nameOrOptions, options);
  return mysqlTable(name, {
    id: varchar("id", { length: 64 }).primaryKey(),
    filename: text("filename").notNull(),
    mimeType: varchar("mime_type", { length: 128 }).notNull(),
    // Byte size: bigint mode-number (files pass 2 GiB).
    size: bigint("size", { mode: "number" }).notNull().default(0),
    url: text("url").notNull(),
    path: text("path"),
    storageKey: text("storage_key"),
    isPrivate: boolean("is_private").notNull().default(false),
    checksum: varchar("checksum", { length: 128 }),
    recordId: varchar("record_id", { length: 64 }),
    collection: varchar("collection", { length: 191 }),
    tenantId: varchar("tenant_id", { length: 64 }),
    createdAt: datetime("created_at", { fsp: 3 }),
    updatedAt: datetime("updated_at", { fsp: 3 }),
  }, (table) => [
    // Asset list: tenant + collection/record filters (perf B); the
    // collection/record index serves system-scope collection lookups.
    index(`${name}_tenant_collection_record_idx`).on(table.tenantId, table.collection, table.recordId),
    index(`${name}_record_idx`).on(table.collection, table.recordId),
  ]);
}

export type MediaAssetTable = ReturnType<typeof declareMediaAssetTable>;
