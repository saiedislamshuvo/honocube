{/* Generated from the schema factories — do not edit by hand. Regenerate with the owning package's scripts/generate-table-gists.mjs. */}

### metadata_definitions

#### SQLite / Cloudflare D1 — `declareMetadataDefinitionTable`

```ts
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const metadataDefinitions = sqliteTable("metadata_definitions", {
  id: text("id").primaryKey(),
  resource: text("resource").notNull(),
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
  index("metadata_definitions_resource_tenant_idx").on(t.resource, t.tenantId),
  uniqueIndex("metadata_definitions_resource_name_tenant_unique").on(t.resource, t.name, t.tenantId),
]);
```

```sql
CREATE TABLE "metadata_definitions" (
  "id" text PRIMARY KEY,
  "resource" text NOT NULL,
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
CREATE INDEX "metadata_definitions_resource_tenant_idx" ON "metadata_definitions" ("resource", "tenant_id");
CREATE UNIQUE INDEX "metadata_definitions_resource_name_tenant_unique" ON "metadata_definitions" ("resource", "name", "tenant_id");
```

#### PostgreSQL — `declareMetadataDefinitionTable`

```ts
import { boolean, index, integer, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";

export const metadataDefinitions = pgTable("metadata_definitions", {
  id: text("id").primaryKey(),
  resource: text("resource").notNull(),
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
  index("metadata_definitions_resource_tenant_idx").on(t.resource, t.tenantId),
  uniqueIndex("metadata_definitions_resource_name_tenant_unique").on(t.resource, t.name, t.tenantId),
]);
```

```sql
CREATE TABLE "metadata_definitions" (
  "id" text PRIMARY KEY,
  "resource" text NOT NULL,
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
CREATE INDEX "metadata_definitions_resource_tenant_idx" ON "metadata_definitions" ("resource", "tenant_id");
CREATE UNIQUE INDEX "metadata_definitions_resource_name_tenant_unique" ON "metadata_definitions" ("resource", "name", "tenant_id");
```

#### MySQL — `declareMetadataDefinitionTable`

```ts
import { boolean, index, int, json, mysqlTable, text, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

export const metadataDefinitions = mysqlTable("metadata_definitions", {
  id: varchar("id", { length: 64 }).primaryKey(),
  resource: varchar("resource", { length: 191 }).notNull(),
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
  index("metadata_definitions_resource_tenant_idx").on(t.resource, t.tenantId),
  uniqueIndex("metadata_definitions_resource_name_tenant_unique").on(t.resource, t.name, t.tenantId),
]);
```

```sql
CREATE TABLE `metadata_definitions` (
  `id` varchar(64) PRIMARY KEY,
  `resource` varchar(191) NOT NULL,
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
CREATE INDEX `metadata_definitions_resource_tenant_idx` ON `metadata_definitions` (`resource`, `tenant_id`);
CREATE UNIQUE INDEX `metadata_definitions_resource_name_tenant_unique` ON `metadata_definitions` (`resource`, `name`, `tenant_id`);
```

### purchase_order_metadatas

#### SQLite / Cloudflare D1 — `declareMetadataTable`

```ts
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const purchaseOrderMetadatas = sqliteTable("purchase_order_metadatas", {
  id: text("id").primaryKey(),
  recordId: text("record_id").notNull(),
  tenantId: text("tenant_id").notNull().default(""),
  values: text("values").notNull(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
}, (t) => [
  uniqueIndex("purchase_order_metadatas_record_tenant_unique").on(t.recordId, t.tenantId),
  index("purchase_order_metadatas_tenant_idx").on(t.tenantId),
]);
```

```sql
CREATE TABLE "purchase_order_metadatas" (
  "id" text PRIMARY KEY,
  "record_id" text NOT NULL,
  "tenant_id" text NOT NULL DEFAULT '',
  "values" text NOT NULL,
  "created_at" integer NOT NULL,
  "updated_at" integer NOT NULL
);
CREATE UNIQUE INDEX "purchase_order_metadatas_record_tenant_unique" ON "purchase_order_metadatas" ("record_id", "tenant_id");
CREATE INDEX "purchase_order_metadatas_tenant_idx" ON "purchase_order_metadatas" ("tenant_id");
```

#### PostgreSQL — `declareMetadataTable`

```ts
import { bigint, index, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";

export const purchaseOrderMetadatas = pgTable("purchase_order_metadatas", {
  id: text("id").primaryKey(),
  recordId: text("record_id").notNull(),
  tenantId: text("tenant_id").notNull().default(""),
  values: jsonb("values").notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
}, (t) => [
  uniqueIndex("purchase_order_metadatas_record_tenant_unique").on(t.recordId, t.tenantId),
  index("purchase_order_metadatas_tenant_idx").on(t.tenantId),
]);
```

```sql
CREATE TABLE "purchase_order_metadatas" (
  "id" text PRIMARY KEY,
  "record_id" text NOT NULL,
  "tenant_id" text NOT NULL DEFAULT '',
  "values" jsonb NOT NULL,
  "created_at" bigint NOT NULL,
  "updated_at" bigint NOT NULL
);
CREATE UNIQUE INDEX "purchase_order_metadatas_record_tenant_unique" ON "purchase_order_metadatas" ("record_id", "tenant_id");
CREATE INDEX "purchase_order_metadatas_tenant_idx" ON "purchase_order_metadatas" ("tenant_id");
```

#### MySQL — `declareMetadataTable`

```ts
import { bigint, index, json, mysqlTable, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

export const purchaseOrderMetadatas = mysqlTable("purchase_order_metadatas", {
  id: varchar("id", { length: 64 }).primaryKey(),
  recordId: varchar("record_id", { length: 191 }).notNull(),
  tenantId: varchar("tenant_id", { length: 64 }).notNull().default(""),
  values: json("values").notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
}, (t) => [
  uniqueIndex("purchase_order_metadatas_record_tenant_unique").on(t.recordId, t.tenantId),
  index("purchase_order_metadatas_tenant_idx").on(t.tenantId),
]);
```

```sql
CREATE TABLE `purchase_order_metadatas` (
  `id` varchar(64) PRIMARY KEY,
  `record_id` varchar(191) NOT NULL,
  `tenant_id` varchar(64) NOT NULL DEFAULT '',
  `values` json NOT NULL,
  `created_at` bigint NOT NULL,
  `updated_at` bigint NOT NULL
);
CREATE UNIQUE INDEX `purchase_order_metadatas_record_tenant_unique` ON `purchase_order_metadatas` (`record_id`, `tenant_id`);
CREATE INDEX `purchase_order_metadatas_tenant_idx` ON `purchase_order_metadatas` (`tenant_id`);
```
