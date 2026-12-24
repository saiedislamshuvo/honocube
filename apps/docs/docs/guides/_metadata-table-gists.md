{/* Generated from the schema factories — do not edit by hand. Regenerate with the owning package's scripts/generate-table-gists.mjs. */}

### metadata_definitions

#### SQLite / Cloudflare D1 — `declareMetadataFieldTable`

```ts
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const metadata = sqliteTable("metadata_definitions", {
  id: text("id").primaryKey(),
  collection: text("collection").notNull(),
  name: text("name").notNull(),
  label: text("label").notNull(),
  type: text("type").notNull(),
  options: text("options"),
  defaultValue: text("default_value"),
  placeholder: text("placeholder"),
  description: text("description"),
  required: integer("required", { mode: "boolean" }),
  position: integer("position"),
  tenantId: text("tenant_id").notNull().default(""),
}, (t) => [
  index("metadata_definitions_collection_tenant_idx").on(t.collection, t.tenantId),
  uniqueIndex("metadata_definitions_collection_name_tenant_unique").on(t.collection, t.name, t.tenantId),
]);
```

```sql
CREATE TABLE "metadata_definitions" (
  "id" text PRIMARY KEY,
  "collection" text NOT NULL,
  "name" text NOT NULL,
  "label" text NOT NULL,
  "type" text NOT NULL,
  "options" text NULL,
  "default_value" text NULL,
  "placeholder" text NULL,
  "description" text NULL,
  "required" integer NULL,
  "position" integer NULL,
  "tenant_id" text NOT NULL DEFAULT ''
);
CREATE INDEX "metadata_definitions_collection_tenant_idx" ON "metadata_definitions" ("collection", "tenant_id");
CREATE UNIQUE INDEX "metadata_definitions_collection_name_tenant_unique" ON "metadata_definitions" ("collection", "name", "tenant_id");
```

#### PostgreSQL — `declareMetadataFieldTable`

```ts
import { boolean, index, integer, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";

export const metadata = pgTable("metadata_definitions", {
  id: text("id").primaryKey(),
  collection: text("collection").notNull(),
  name: text("name").notNull(),
  label: text("label").notNull(),
  type: text("type").notNull(),
  options: jsonb("options"),
  defaultValue: text("default_value"),
  placeholder: text("placeholder"),
  description: text("description"),
  required: boolean("required"),
  position: integer("position"),
  tenantId: text("tenant_id").notNull().default(""),
}, (t) => [
  index("metadata_definitions_collection_tenant_idx").on(t.collection, t.tenantId),
  uniqueIndex("metadata_definitions_collection_name_tenant_unique").on(t.collection, t.name, t.tenantId),
]);
```

```sql
CREATE TABLE "metadata_definitions" (
  "id" text PRIMARY KEY,
  "collection" text NOT NULL,
  "name" text NOT NULL,
  "label" text NOT NULL,
  "type" text NOT NULL,
  "options" jsonb NULL,
  "default_value" text NULL,
  "placeholder" text NULL,
  "description" text NULL,
  "required" boolean NULL,
  "position" integer NULL,
  "tenant_id" text NOT NULL DEFAULT ''
);
CREATE INDEX "metadata_definitions_collection_tenant_idx" ON "metadata_definitions" ("collection", "tenant_id");
CREATE UNIQUE INDEX "metadata_definitions_collection_name_tenant_unique" ON "metadata_definitions" ("collection", "name", "tenant_id");
```

#### MySQL — `declareMetadataFieldTable`

```ts
import { boolean, index, int, json, mysqlTable, text, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

export const metadata = mysqlTable("metadata_definitions", {
  id: varchar("id", { length: 64 }).primaryKey(),
  collection: varchar("collection", { length: 191 }).notNull(),
  name: varchar("name", { length: 191 }).notNull(),
  label: varchar("label", { length: 191 }).notNull(),
  type: varchar("type", { length: 32 }).notNull(),
  options: json("options"),
  defaultValue: text("default_value"),
  placeholder: varchar("placeholder", { length: 255 }),
  description: text("description"),
  required: boolean("required"),
  position: int("position"),
  tenantId: varchar("tenant_id", { length: 64 }).notNull().default(""),
}, (t) => [
  index("metadata_definitions_collection_tenant_idx").on(t.collection, t.tenantId),
  uniqueIndex("metadata_definitions_collection_name_tenant_unique").on(t.collection, t.name, t.tenantId),
]);
```

```sql
CREATE TABLE `metadata_definitions` (
  `id` varchar(64) PRIMARY KEY,
  `collection` varchar(191) NOT NULL,
  `name` varchar(191) NOT NULL,
  `label` varchar(191) NOT NULL,
  `type` varchar(32) NOT NULL,
  `options` json NULL,
  `default_value` text NULL,
  `placeholder` varchar(255) NULL,
  `description` text NULL,
  `required` boolean NULL,
  `position` int NULL,
  `tenant_id` varchar(64) NOT NULL DEFAULT ''
);
CREATE INDEX `metadata_definitions_collection_tenant_idx` ON `metadata_definitions` (`collection`, `tenant_id`);
CREATE UNIQUE INDEX `metadata_definitions_collection_name_tenant_unique` ON `metadata_definitions` (`collection`, `name`, `tenant_id`);
```
