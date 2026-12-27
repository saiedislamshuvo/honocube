{/* Generated from the schema factories — do not edit by hand. Regenerate with the owning package's scripts/generate-table-gists.mjs. */}

### webhook_outboxeses

#### SQLite / Cloudflare D1 — `declareOutboxTable`

```ts
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const webhookOutboxeses = sqliteTable("webhook_outboxeses", {
  id: text("id").primaryKey(),
  resource: text("resource").notNull(),
  recordId: text("record_id").notNull(),
  event: text("event").notNull(),
  payload: text("payload"),
  headers: text("headers"),
  tenantId: text("tenant_id"),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  nextRetryAt: text("next_retry_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at"),
}, (t) => [
  index("webhook_outboxeses_status_retry_idx").on(t.status, t.nextRetryAt),
]);
```

```sql
CREATE TABLE "webhook_outboxeses" (
  "id" text PRIMARY KEY,
  "resource" text NOT NULL,
  "record_id" text NOT NULL,
  "event" text NOT NULL,
  "payload" text NULL,
  "headers" text NULL,
  "tenant_id" text NULL,
  "status" text NOT NULL DEFAULT 'pending',
  "attempts" integer NOT NULL DEFAULT 0,
  "last_error" text NULL,
  "next_retry_at" text NULL,
  "created_at" text NOT NULL,
  "updated_at" text NULL
);
CREATE INDEX "webhook_outboxeses_status_retry_idx" ON "webhook_outboxeses" ("status", "next_retry_at");
```

#### PostgreSQL — `declareOutboxTable`

```ts
import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const webhookOutboxeses = pgTable("webhook_outboxeses", {
  id: text("id").primaryKey(),
  resource: text("resource").notNull(),
  recordId: text("record_id").notNull(),
  event: text("event").notNull(),
  payload: jsonb("payload"),
  headers: jsonb("headers"),
  tenantId: text("tenant_id"),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  nextRetryAt: timestamp("next_retry_at", { withTimezone: true, mode: "string" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }),
}, (t) => [
  index("webhook_outboxeses_status_retry_idx").on(t.status, t.nextRetryAt),
]);
```

```sql
CREATE TABLE "webhook_outboxeses" (
  "id" text PRIMARY KEY,
  "resource" text NOT NULL,
  "record_id" text NOT NULL,
  "event" text NOT NULL,
  "payload" jsonb NULL,
  "headers" jsonb NULL,
  "tenant_id" text NULL,
  "status" text NOT NULL DEFAULT 'pending',
  "attempts" integer NOT NULL DEFAULT 0,
  "last_error" text NULL,
  "next_retry_at" timestamptz NULL,
  "created_at" timestamptz NOT NULL,
  "updated_at" timestamptz NULL
);
CREATE INDEX "webhook_outboxeses_status_retry_idx" ON "webhook_outboxeses" ("status", "next_retry_at");
```

#### MySQL — `declareOutboxTable`

```ts
import { datetime, index, int, json, mysqlTable, text, varchar } from "drizzle-orm/mysql-core";

export const webhookOutboxeses = mysqlTable("webhook_outboxeses", {
  id: varchar("id", { length: 64 }).primaryKey(),
  resource: varchar("resource", { length: 191 }).notNull(),
  recordId: varchar("record_id", { length: 64 }).notNull(),
  event: varchar("event", { length: 32 }).notNull(),
  payload: json("payload"),
  headers: json("headers"),
  tenantId: varchar("tenant_id", { length: 64 }),
  status: varchar("status", { length: 16 }).notNull().default("pending"),
  attempts: int("attempts").notNull().default(0),
  lastError: text("last_error"),
  nextRetryAt: datetime("next_retry_at", { fsp: 3 }),
  createdAt: datetime("created_at", { fsp: 3 }).notNull(),
  updatedAt: datetime("updated_at", { fsp: 3 }),
}, (t) => [
  index("webhook_outboxeses_status_retry_idx").on(t.status, t.nextRetryAt),
]);
```

```sql
CREATE TABLE `webhook_outboxeses` (
  `id` varchar(64) PRIMARY KEY,
  `resource` varchar(191) NOT NULL,
  `record_id` varchar(64) NOT NULL,
  `event` varchar(32) NOT NULL,
  `payload` json NULL,
  `headers` json NULL,
  `tenant_id` varchar(64) NULL,
  `status` varchar(16) NOT NULL DEFAULT 'pending',
  `attempts` int NOT NULL DEFAULT 0,
  `last_error` text NULL,
  `next_retry_at` datetime(3) NULL,
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NULL
);
CREATE INDEX `webhook_outboxeses_status_retry_idx` ON `webhook_outboxeses` (`status`, `next_retry_at`);
```

### webhook_deliveries

#### SQLite / Cloudflare D1 — `declareWebhookDeliveryTable`

```ts
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const webhookDeliveries = sqliteTable("webhook_deliveries", {
  id: text("id").primaryKey(),
  outboxId: text("outbox_id"),
  endpointUrl: text("endpoint_url").notNull(),
  event: text("event").notNull(),
  attempt: integer("attempt").notNull().default(1),
  statusCode: integer("status_code"),
  durationMs: integer("duration_ms").notNull().default(0),
  error: text("error"),
  requestHeaders: text("request_headers"),
  requestPayload: text("request_payload"),
  responseBody: text("response_body"),
  tenantId: text("tenant_id"),
  timestamp: text("timestamp").notNull(),
}, (t) => [
  index("webhook_deliveries_tenant_timestamp_idx").on(t.tenantId, t.timestamp),
]);
```

```sql
CREATE TABLE "webhook_deliveries" (
  "id" text PRIMARY KEY,
  "outbox_id" text NULL,
  "endpoint_url" text NOT NULL,
  "event" text NOT NULL,
  "attempt" integer NOT NULL DEFAULT 1,
  "status_code" integer NULL,
  "duration_ms" integer NOT NULL DEFAULT 0,
  "error" text NULL,
  "request_headers" text NULL,
  "request_payload" text NULL,
  "response_body" text NULL,
  "tenant_id" text NULL,
  "timestamp" text NOT NULL
);
CREATE INDEX "webhook_deliveries_tenant_timestamp_idx" ON "webhook_deliveries" ("tenant_id", "timestamp");
```

#### PostgreSQL — `declareWebhookDeliveryTable`

```ts
import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const webhookDeliveries = pgTable("webhook_deliveries", {
  id: text("id").primaryKey(),
  outboxId: text("outbox_id"),
  endpointUrl: text("endpoint_url").notNull(),
  event: text("event").notNull(),
  attempt: integer("attempt").notNull().default(1),
  statusCode: integer("status_code"),
  durationMs: integer("duration_ms").notNull().default(0),
  error: text("error"),
  requestHeaders: jsonb("request_headers"),
  requestPayload: jsonb("request_payload"),
  responseBody: text("response_body"),
  tenantId: text("tenant_id"),
  timestamp: timestamp("timestamp", { withTimezone: true, mode: "string" }).notNull(),
}, (t) => [
  index("webhook_deliveries_tenant_timestamp_idx").on(t.tenantId, t.timestamp),
]);
```

```sql
CREATE TABLE "webhook_deliveries" (
  "id" text PRIMARY KEY,
  "outbox_id" text NULL,
  "endpoint_url" text NOT NULL,
  "event" text NOT NULL,
  "attempt" integer NOT NULL DEFAULT 1,
  "status_code" integer NULL,
  "duration_ms" integer NOT NULL DEFAULT 0,
  "error" text NULL,
  "request_headers" jsonb NULL,
  "request_payload" jsonb NULL,
  "response_body" text NULL,
  "tenant_id" text NULL,
  "timestamp" timestamptz NOT NULL
);
CREATE INDEX "webhook_deliveries_tenant_timestamp_idx" ON "webhook_deliveries" ("tenant_id", "timestamp");
```

#### MySQL — `declareWebhookDeliveryTable`

```ts
import { datetime, index, int, json, mysqlTable, text, varchar } from "drizzle-orm/mysql-core";

export const webhookDeliveries = mysqlTable("webhook_deliveries", {
  id: varchar("id", { length: 64 }).primaryKey(),
  outboxId: varchar("outbox_id", { length: 64 }),
  endpointUrl: varchar("endpoint_url", { length: 512 }).notNull(),
  event: varchar("event", { length: 32 }).notNull(),
  attempt: int("attempt").notNull().default(1),
  statusCode: int("status_code"),
  durationMs: int("duration_ms").notNull().default(0),
  error: text("error"),
  requestHeaders: json("request_headers"),
  requestPayload: json("request_payload"),
  responseBody: text("response_body"),
  tenantId: varchar("tenant_id", { length: 64 }),
  timestamp: datetime("timestamp", { fsp: 3 }).notNull(),
}, (t) => [
  index("webhook_deliveries_tenant_timestamp_idx").on(t.tenantId, t.timestamp),
]);
```

```sql
CREATE TABLE `webhook_deliveries` (
  `id` varchar(64) PRIMARY KEY,
  `outbox_id` varchar(64) NULL,
  `endpoint_url` varchar(512) NOT NULL,
  `event` varchar(32) NOT NULL,
  `attempt` int NOT NULL DEFAULT 1,
  `status_code` int NULL,
  `duration_ms` int NOT NULL DEFAULT 0,
  `error` text NULL,
  `request_headers` json NULL,
  `request_payload` json NULL,
  `response_body` text NULL,
  `tenant_id` varchar(64) NULL,
  `timestamp` datetime(3) NOT NULL
);
CREATE INDEX `webhook_deliveries_tenant_timestamp_idx` ON `webhook_deliveries` (`tenant_id`, `timestamp`);
```

### webhook_endpoints

#### SQLite / Cloudflare D1 — `declareWebhookEndpointTable`

```ts
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const webhookEndpoints = sqliteTable("webhook_endpoints", {
  id: text("id").primaryKey(),
  name: text("name"),
  description: text("description"),
  url: text("url").notNull(),
  secret: text("secret").notNull(),
  events: text("events"),
  headers: text("headers"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  tenantId: text("tenant_id"),
  createdAt: text("created_at"),
  updatedAt: text("updated_at"),
}, (t) => [
  index("webhook_endpoints_tenant_idx").on(t.tenantId),
]);
```

```sql
CREATE TABLE "webhook_endpoints" (
  "id" text PRIMARY KEY,
  "name" text NULL,
  "description" text NULL,
  "url" text NOT NULL,
  "secret" text NOT NULL,
  "events" text NULL,
  "headers" text NULL,
  "enabled" integer NOT NULL DEFAULT true,
  "tenant_id" text NULL,
  "created_at" text NULL,
  "updated_at" text NULL
);
CREATE INDEX "webhook_endpoints_tenant_idx" ON "webhook_endpoints" ("tenant_id");
```

#### PostgreSQL — `declareWebhookEndpointTable`

```ts
import { boolean, index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const webhookEndpoints = pgTable("webhook_endpoints", {
  id: text("id").primaryKey(),
  name: text("name"),
  description: text("description"),
  url: text("url").notNull(),
  secret: text("secret").notNull(),
  events: jsonb("events"),
  headers: jsonb("headers"),
  enabled: boolean("enabled").notNull().default(true),
  tenantId: text("tenant_id"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }),
}, (t) => [
  index("webhook_endpoints_tenant_idx").on(t.tenantId),
]);
```

```sql
CREATE TABLE "webhook_endpoints" (
  "id" text PRIMARY KEY,
  "name" text NULL,
  "description" text NULL,
  "url" text NOT NULL,
  "secret" text NOT NULL,
  "events" jsonb NULL,
  "headers" jsonb NULL,
  "enabled" boolean NOT NULL DEFAULT true,
  "tenant_id" text NULL,
  "created_at" timestamptz NULL,
  "updated_at" timestamptz NULL
);
CREATE INDEX "webhook_endpoints_tenant_idx" ON "webhook_endpoints" ("tenant_id");
```

#### MySQL — `declareWebhookEndpointTable`

```ts
import { boolean, datetime, index, json, mysqlTable, text, varchar } from "drizzle-orm/mysql-core";

export const webhookEndpoints = mysqlTable("webhook_endpoints", {
  id: varchar("id", { length: 64 }).primaryKey(),
  name: varchar("name", { length: 191 }),
  description: text("description"),
  url: varchar("url", { length: 512 }).notNull(),
  secret: varchar("secret", { length: 128 }).notNull(),
  events: json("events"),
  headers: json("headers"),
  enabled: boolean("enabled").notNull().default(true),
  tenantId: varchar("tenant_id", { length: 64 }),
  createdAt: datetime("created_at", { fsp: 3 }),
  updatedAt: datetime("updated_at", { fsp: 3 }),
}, (t) => [
  index("webhook_endpoints_tenant_idx").on(t.tenantId),
]);
```

```sql
CREATE TABLE `webhook_endpoints` (
  `id` varchar(64) PRIMARY KEY,
  `name` varchar(191) NULL,
  `description` text NULL,
  `url` varchar(512) NOT NULL,
  `secret` varchar(128) NOT NULL,
  `events` json NULL,
  `headers` json NULL,
  `enabled` boolean NOT NULL DEFAULT true,
  `tenant_id` varchar(64) NULL,
  `created_at` datetime(3) NULL,
  `updated_at` datetime(3) NULL
);
CREATE INDEX `webhook_endpoints_tenant_idx` ON `webhook_endpoints` (`tenant_id`);
```
