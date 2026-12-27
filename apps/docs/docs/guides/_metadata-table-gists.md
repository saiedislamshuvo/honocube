{/* Generated from the schema factories — do not edit by hand. Regenerate with the owning package's scripts/generate-table-gists.mjs. */}

### metadata_definitions

#### SQLite / Cloudflare D1 — `declareMetadataDefinitionTable`

```ts
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const metadataDefinitions = sqliteTable("metadata_definitions", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull().default(""),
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
}, (t) => [
  index("metadata_definitions_tenant_resource_idx").on(t.tenantId, t.resource),
  uniqueIndex("metadata_definitions_tenant_resource_name_unique").on(t.tenantId, t.resource, t.name),
]);
```

```sql
CREATE TABLE "metadata_definitions" (
  "id" text PRIMARY KEY,
  "tenant_id" text NOT NULL DEFAULT '',
  "resource" text NOT NULL,
  "name" text NOT NULL,
  "label" text NOT NULL,
  "type" text NOT NULL,
  "options" text NULL,
  "default_value" text NULL,
  "placeholder" text NULL,
  "description" text NULL,
  "required" integer NULL,
  "position" integer NULL
);
CREATE INDEX "metadata_definitions_tenant_resource_idx" ON "metadata_definitions" ("tenant_id", "resource");
CREATE UNIQUE INDEX "metadata_definitions_tenant_resource_name_unique" ON "metadata_definitions" ("tenant_id", "resource", "name");
```

#### PostgreSQL — `declareMetadataDefinitionTable`

```ts
import { boolean, index, integer, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";

export const metadataDefinitions = pgTable("metadata_definitions", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull().default(""),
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
}, (t) => [
  index("metadata_definitions_tenant_resource_idx").on(t.tenantId, t.resource),
  uniqueIndex("metadata_definitions_tenant_resource_name_unique").on(t.tenantId, t.resource, t.name),
]);
```

```sql
CREATE TABLE "metadata_definitions" (
  "id" text PRIMARY KEY,
  "tenant_id" text NOT NULL DEFAULT '',
  "resource" text NOT NULL,
  "name" text NOT NULL,
  "label" text NOT NULL,
  "type" text NOT NULL,
  "options" jsonb NULL,
  "default_value" text NULL,
  "placeholder" text NULL,
  "description" text NULL,
  "required" boolean NULL,
  "position" integer NULL
);
CREATE INDEX "metadata_definitions_tenant_resource_idx" ON "metadata_definitions" ("tenant_id", "resource");
CREATE UNIQUE INDEX "metadata_definitions_tenant_resource_name_unique" ON "metadata_definitions" ("tenant_id", "resource", "name");
```

#### MySQL — `declareMetadataDefinitionTable`

```ts
import { boolean, index, int, json, mysqlTable, text, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

export const metadataDefinitions = mysqlTable("metadata_definitions", {
  id: varchar("id", { length: 64 }).primaryKey(),
  tenantId: varchar("tenant_id", { length: 64 }).notNull().default(""),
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
}, (t) => [
  index("metadata_definitions_tenant_resource_idx").on(t.tenantId, t.resource),
  uniqueIndex("metadata_definitions_tenant_resource_name_unique").on(t.tenantId, t.resource, t.name),
]);
```

```sql
CREATE TABLE `metadata_definitions` (
  `id` varchar(64) PRIMARY KEY,
  `tenant_id` varchar(64) NOT NULL DEFAULT '',
  `resource` varchar(191) NOT NULL,
  `name` varchar(191) NOT NULL,
  `label` varchar(191) NOT NULL,
  `type` varchar(32) NOT NULL,
  `options` json NULL,
  `default_value` text NULL,
  `placeholder` varchar(255) NULL,
  `description` text NULL,
  `required` boolean NULL,
  `position` int NULL
);
CREATE INDEX `metadata_definitions_tenant_resource_idx` ON `metadata_definitions` (`tenant_id`, `resource`);
CREATE UNIQUE INDEX `metadata_definitions_tenant_resource_name_unique` ON `metadata_definitions` (`tenant_id`, `resource`, `name`);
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

### custom_objects

#### SQLite / Cloudflare D1 — `declareCustomObjectTable`

```ts
import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const customObjects = sqliteTable("custom_objects", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull().default(""),
  name: text("name").notNull(),
  label: text("label").notNull(),
  pluralLabel: text("plural_label"),
  fields: text("fields").notNull(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
}, (t) => [
  uniqueIndex("custom_objects_tenant_name_unique").on(t.tenantId, t.name),
]);
```

```sql
CREATE TABLE "custom_objects" (
  "id" text PRIMARY KEY,
  "tenant_id" text NOT NULL DEFAULT '',
  "name" text NOT NULL,
  "label" text NOT NULL,
  "plural_label" text NULL,
  "fields" text NOT NULL,
  "created_at" integer NOT NULL,
  "updated_at" integer NOT NULL
);
CREATE UNIQUE INDEX "custom_objects_tenant_name_unique" ON "custom_objects" ("tenant_id", "name");
```

#### PostgreSQL — `declareCustomObjectTable`

```ts
import { bigint, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";

export const customObjects = pgTable("custom_objects", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull().default(""),
  name: text("name").notNull(),
  label: text("label").notNull(),
  pluralLabel: text("plural_label"),
  fields: jsonb("fields").notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
}, (t) => [
  uniqueIndex("custom_objects_tenant_name_unique").on(t.tenantId, t.name),
]);
```

```sql
CREATE TABLE "custom_objects" (
  "id" text PRIMARY KEY,
  "tenant_id" text NOT NULL DEFAULT '',
  "name" text NOT NULL,
  "label" text NOT NULL,
  "plural_label" text NULL,
  "fields" jsonb NOT NULL,
  "created_at" bigint NOT NULL,
  "updated_at" bigint NOT NULL
);
CREATE UNIQUE INDEX "custom_objects_tenant_name_unique" ON "custom_objects" ("tenant_id", "name");
```

#### MySQL — `declareCustomObjectTable`

```ts
import { bigint, json, mysqlTable, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

export const customObjects = mysqlTable("custom_objects", {
  id: varchar("id", { length: 64 }).primaryKey(),
  tenantId: varchar("tenant_id", { length: 64 }).notNull().default(""),
  name: varchar("name", { length: 191 }).notNull(),
  label: varchar("label", { length: 191 }).notNull(),
  pluralLabel: varchar("plural_label", { length: 191 }),
  fields: json("fields").notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
}, (t) => [
  uniqueIndex("custom_objects_tenant_name_unique").on(t.tenantId, t.name),
]);
```

```sql
CREATE TABLE `custom_objects` (
  `id` varchar(64) PRIMARY KEY,
  `tenant_id` varchar(64) NOT NULL DEFAULT '',
  `name` varchar(191) NOT NULL,
  `label` varchar(191) NOT NULL,
  `plural_label` varchar(191) NULL,
  `fields` json NOT NULL,
  `created_at` bigint NOT NULL,
  `updated_at` bigint NOT NULL
);
CREATE UNIQUE INDEX `custom_objects_tenant_name_unique` ON `custom_objects` (`tenant_id`, `name`);
```

### custom_records

#### SQLite / Cloudflare D1 — `declareCustomRecordTable`

```ts
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const customRecords = sqliteTable("custom_records", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull().default(""),
  objectName: text("object_name").notNull(),
  values: text("values").notNull(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
}, (t) => [
  index("custom_records_tenant_object_idx").on(t.tenantId, t.objectName),
  index("custom_records_object_idx").on(t.objectName),
]);
```

```sql
CREATE TABLE "custom_records" (
  "id" text PRIMARY KEY,
  "tenant_id" text NOT NULL DEFAULT '',
  "object_name" text NOT NULL,
  "values" text NOT NULL,
  "created_at" integer NOT NULL,
  "updated_at" integer NOT NULL
);
CREATE INDEX "custom_records_tenant_object_idx" ON "custom_records" ("tenant_id", "object_name");
CREATE INDEX "custom_records_object_idx" ON "custom_records" ("object_name");
```

#### PostgreSQL — `declareCustomRecordTable`

```ts
import { bigint, index, jsonb, pgTable, text } from "drizzle-orm/pg-core";

export const customRecords = pgTable("custom_records", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull().default(""),
  objectName: text("object_name").notNull(),
  values: jsonb("values").notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
}, (t) => [
  index("custom_records_tenant_object_idx").on(t.tenantId, t.objectName),
  index("custom_records_object_idx").on(t.objectName),
]);
```

```sql
CREATE TABLE "custom_records" (
  "id" text PRIMARY KEY,
  "tenant_id" text NOT NULL DEFAULT '',
  "object_name" text NOT NULL,
  "values" jsonb NOT NULL,
  "created_at" bigint NOT NULL,
  "updated_at" bigint NOT NULL
);
CREATE INDEX "custom_records_tenant_object_idx" ON "custom_records" ("tenant_id", "object_name");
CREATE INDEX "custom_records_object_idx" ON "custom_records" ("object_name");
```

#### MySQL — `declareCustomRecordTable`

```ts
import { bigint, index, json, mysqlTable, varchar } from "drizzle-orm/mysql-core";

export const customRecords = mysqlTable("custom_records", {
  id: varchar("id", { length: 64 }).primaryKey(),
  tenantId: varchar("tenant_id", { length: 64 }).notNull().default(""),
  objectName: varchar("object_name", { length: 191 }).notNull(),
  values: json("values").notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
}, (t) => [
  index("custom_records_tenant_object_idx").on(t.tenantId, t.objectName),
  index("custom_records_object_idx").on(t.objectName),
]);
```

```sql
CREATE TABLE `custom_records` (
  `id` varchar(64) PRIMARY KEY,
  `tenant_id` varchar(64) NOT NULL DEFAULT '',
  `object_name` varchar(191) NOT NULL,
  `values` json NOT NULL,
  `created_at` bigint NOT NULL,
  `updated_at` bigint NOT NULL
);
CREATE INDEX `custom_records_tenant_object_idx` ON `custom_records` (`tenant_id`, `object_name`);
CREATE INDEX `custom_records_object_idx` ON `custom_records` (`object_name`);
```

### settings

#### SQLite / Cloudflare D1 — `declareSettingsTable`

```ts
import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const settings = sqliteTable("settings", {
  tenantId: text("tenant_id").notNull().default(""),
  key: text("key").notNull(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at").notNull(),
}, (t) => [
  uniqueIndex("settings_tenant_key_unique").on(t.tenantId, t.key),
]);
```

```sql
CREATE TABLE "settings" (
  "tenant_id" text NOT NULL DEFAULT '',
  "key" text NOT NULL,
  "value" text NOT NULL,
  "updated_at" integer NOT NULL
);
CREATE UNIQUE INDEX "settings_tenant_key_unique" ON "settings" ("tenant_id", "key");
```

#### PostgreSQL — `declareSettingsTable`

```ts
import { bigint, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";

export const settings = pgTable("settings", {
  tenantId: text("tenant_id").notNull().default(""),
  key: text("key").notNull(),
  value: text("value").notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
}, (t) => [
  uniqueIndex("settings_tenant_key_unique").on(t.tenantId, t.key),
]);
```

```sql
CREATE TABLE "settings" (
  "tenant_id" text NOT NULL DEFAULT '',
  "key" text NOT NULL,
  "value" text NOT NULL,
  "updated_at" bigint NOT NULL
);
CREATE UNIQUE INDEX "settings_tenant_key_unique" ON "settings" ("tenant_id", "key");
```

#### MySQL — `declareSettingsTable`

```ts
import { bigint, mysqlTable, text, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

export const settings = mysqlTable("settings", {
  tenantId: varchar("tenant_id", { length: 64 }).notNull().default(""),
  key: varchar("key", { length: 191 }).notNull(),
  value: text("value").notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
}, (t) => [
  uniqueIndex("settings_tenant_key_unique").on(t.tenantId, t.key),
]);
```

```sql
CREATE TABLE `settings` (
  `tenant_id` varchar(64) NOT NULL DEFAULT '',
  `key` varchar(191) NOT NULL,
  `value` text NOT NULL,
  `updated_at` bigint NOT NULL
);
CREATE UNIQUE INDEX `settings_tenant_key_unique` ON `settings` (`tenant_id`, `key`);
```
