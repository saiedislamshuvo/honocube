{/* Generated from the schema factories — do not edit by hand. Regenerate with the owning package's scripts/generate-table-gists.mjs. */}

### media_assets

#### SQLite / Cloudflare D1 — `declareMediaAssetTable`

```ts
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const mediaAssets = sqliteTable("media_assets", {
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
}, (t) => [
  index("media_assets_tenant_collection_record_idx").on(t.tenantId, t.collection, t.recordId),
  index("media_assets_record_idx").on(t.collection, t.recordId),
]);
```

```sql
CREATE TABLE "media_assets" (
  "id" text PRIMARY KEY,
  "filename" text NOT NULL,
  "mime_type" text NOT NULL,
  "size" integer NOT NULL DEFAULT 0,
  "url" text NOT NULL,
  "path" text NULL,
  "storage_key" text NULL,
  "is_private" integer NOT NULL DEFAULT false,
  "checksum" text NULL,
  "record_id" text NULL,
  "collection" text NULL,
  "tenant_id" text NULL,
  "created_at" text NULL,
  "updated_at" text NULL
);
CREATE INDEX "media_assets_tenant_collection_record_idx" ON "media_assets" ("tenant_id", "collection", "record_id");
CREATE INDEX "media_assets_record_idx" ON "media_assets" ("collection", "record_id");
```

#### PostgreSQL — `declareMediaAssetTable`

```ts
import { bigint, boolean, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const mediaAssets = pgTable("media_assets", {
  id: text("id").primaryKey(),
  filename: text("filename").notNull(),
  mimeType: text("mime_type").notNull(),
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
}, (t) => [
  index("media_assets_tenant_collection_record_idx").on(t.tenantId, t.collection, t.recordId),
  index("media_assets_record_idx").on(t.collection, t.recordId),
]);
```

```sql
CREATE TABLE "media_assets" (
  "id" text PRIMARY KEY,
  "filename" text NOT NULL,
  "mime_type" text NOT NULL,
  "size" bigint NOT NULL DEFAULT 0,
  "url" text NOT NULL,
  "path" text NULL,
  "storage_key" text NULL,
  "is_private" boolean NOT NULL DEFAULT false,
  "checksum" text NULL,
  "record_id" text NULL,
  "collection" text NULL,
  "tenant_id" text NULL,
  "created_at" timestamptz NULL,
  "updated_at" timestamptz NULL
);
CREATE INDEX "media_assets_tenant_collection_record_idx" ON "media_assets" ("tenant_id", "collection", "record_id");
CREATE INDEX "media_assets_record_idx" ON "media_assets" ("collection", "record_id");
```

#### MySQL — `declareMediaAssetTable`

```ts
import { bigint, boolean, datetime, index, mysqlTable, text, varchar } from "drizzle-orm/mysql-core";

export const mediaAssets = mysqlTable("media_assets", {
  id: varchar("id", { length: 64 }).primaryKey(),
  filename: text("filename").notNull(),
  mimeType: varchar("mime_type", { length: 128 }).notNull(),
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
}, (t) => [
  index("media_assets_tenant_collection_record_idx").on(t.tenantId, t.collection, t.recordId),
  index("media_assets_record_idx").on(t.collection, t.recordId),
]);
```

```sql
CREATE TABLE `media_assets` (
  `id` varchar(64) PRIMARY KEY,
  `filename` text NOT NULL,
  `mime_type` varchar(128) NOT NULL,
  `size` bigint NOT NULL DEFAULT 0,
  `url` text NOT NULL,
  `path` text NULL,
  `storage_key` text NULL,
  `is_private` boolean NOT NULL DEFAULT false,
  `checksum` varchar(128) NULL,
  `record_id` varchar(64) NULL,
  `collection` varchar(191) NULL,
  `tenant_id` varchar(64) NULL,
  `created_at` datetime(3) NULL,
  `updated_at` datetime(3) NULL
);
CREATE INDEX `media_assets_tenant_collection_record_idx` ON `media_assets` (`tenant_id`, `collection`, `record_id`);
CREATE INDEX `media_assets_record_idx` ON `media_assets` (`collection`, `record_id`);
```
