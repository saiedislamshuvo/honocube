{/* Generated from the schema factories — do not edit by hand. Regenerate with the owning package's scripts/generate-table-gists.mjs. */}

### honocube_idempotency

#### SQLite / Cloudflare D1 — `declareSqliteIdempotencyTable`

```ts
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const honocubeIdempotency = sqliteTable("honocube_idempotency", {
  key: text("key").primaryKey(),
  fingerprint: text("fingerprint").notNull(),
  status: text("status").notNull(),
  claimToken: text("claim_token"),
  responseStatus: integer("response_status"),
  responseHeaders: text("response_headers"),
  responseBody: text("response_body"),
  createdAt: integer("created_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
}, (t) => [
  index("honocube_idempotency_expires_at_idx").on(t.expiresAt),
]);
```

```sql
CREATE TABLE "honocube_idempotency" (
  "key" text PRIMARY KEY,
  "fingerprint" text NOT NULL,
  "status" text NOT NULL,
  "claim_token" text NULL,
  "response_status" integer NULL,
  "response_headers" text NULL,
  "response_body" text NULL,
  "created_at" integer NOT NULL,
  "expires_at" integer NOT NULL
);
CREATE INDEX "honocube_idempotency_expires_at_idx" ON "honocube_idempotency" ("expires_at");
```

#### PostgreSQL — `declarePostgresIdempotencyTable`

```ts
import { bigint, index, integer, pgTable, text } from "drizzle-orm/pg-core";

export const honocubeIdempotency = pgTable("honocube_idempotency", {
  key: text("key").primaryKey(),
  fingerprint: text("fingerprint").notNull(),
  status: text("status").notNull(),
  claimToken: text("claim_token"),
  responseStatus: integer("response_status"),
  responseHeaders: text("response_headers"),
  responseBody: text("response_body"),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  expiresAt: bigint("expires_at", { mode: "number" }).notNull(),
}, (t) => [
  index("honocube_idempotency_expires_at_idx").on(t.expiresAt),
]);
```

```sql
CREATE TABLE "honocube_idempotency" (
  "key" text PRIMARY KEY,
  "fingerprint" text NOT NULL,
  "status" text NOT NULL,
  "claim_token" text NULL,
  "response_status" integer NULL,
  "response_headers" text NULL,
  "response_body" text NULL,
  "created_at" bigint NOT NULL,
  "expires_at" bigint NOT NULL
);
CREATE INDEX "honocube_idempotency_expires_at_idx" ON "honocube_idempotency" ("expires_at");
```

#### MySQL — `declareMysqlIdempotencyTable`

```ts
import { bigint, index, int, mediumtext, mysqlTable, varchar } from "drizzle-orm/mysql-core";

export const honocubeIdempotency = mysqlTable("honocube_idempotency", {
  key: varchar("key", { length: 191 }).primaryKey(),
  fingerprint: varchar("fingerprint", { length: 191 }).notNull(),
  status: varchar("status", { length: 32 }).notNull(),
  claimToken: varchar("claim_token", { length: 191 }),
  responseStatus: int("response_status"),
  responseHeaders: mediumtext("response_headers"),
  responseBody: mediumtext("response_body"),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  expiresAt: bigint("expires_at", { mode: "number" }).notNull(),
}, (t) => [
  index("honocube_idempotency_expires_at_idx").on(t.expiresAt),
]);
```

```sql
CREATE TABLE `honocube_idempotency` (
  `key` varchar(191) PRIMARY KEY,
  `fingerprint` varchar(191) NOT NULL,
  `status` varchar(32) NOT NULL,
  `claim_token` varchar(191) NULL,
  `response_status` int NULL,
  `response_headers` mediumtext NULL,
  `response_body` mediumtext NULL,
  `created_at` bigint NOT NULL,
  `expires_at` bigint NOT NULL
);
CREATE INDEX `honocube_idempotency_expires_at_idx` ON `honocube_idempotency` (`expires_at`);
```

### honocube_naming_counter

#### SQLite / Cloudflare D1 — `declareSqliteNamingCounterTable`

```ts
import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const honocubeNamingCounter = sqliteTable("honocube_naming_counter", {
  tenantId: text("tenant_id").notNull().default(""),
  series: text("series").notNull(),
  value: integer("value").notNull().default(0),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.series] }),
]);
```

```sql
CREATE TABLE "honocube_naming_counter" (
  "tenant_id" text NOT NULL DEFAULT '',
  "series" text NOT NULL,
  "value" integer NOT NULL DEFAULT 0,
  PRIMARY KEY ("tenant_id", "series")
);
```

#### PostgreSQL — `declarePostgresNamingCounterTable`

```ts
import { bigint, pgTable, primaryKey, text } from "drizzle-orm/pg-core";

export const honocubeNamingCounter = pgTable("honocube_naming_counter", {
  tenantId: text("tenant_id").notNull().default(""),
  series: text("series").notNull(),
  value: bigint("value", { mode: "number" }).notNull().default(0),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.series] }),
]);
```

```sql
CREATE TABLE "honocube_naming_counter" (
  "tenant_id" text NOT NULL DEFAULT '',
  "series" text NOT NULL,
  "value" bigint NOT NULL DEFAULT 0,
  PRIMARY KEY ("tenant_id", "series")
);
```

#### MySQL — `declareMysqlNamingCounterTable`

```ts
import { bigint, mysqlTable, primaryKey, varchar } from "drizzle-orm/mysql-core";

export const honocubeNamingCounter = mysqlTable("honocube_naming_counter", {
  tenantId: varchar("tenant_id", { length: 191 }).notNull().default(""),
  series: varchar("series", { length: 191 }).notNull(),
  value: bigint("value", { mode: "number" }).notNull().default(0),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.series] }),
]);
```

```sql
CREATE TABLE `honocube_naming_counter` (
  `tenant_id` varchar(191) NOT NULL DEFAULT '',
  `series` varchar(191) NOT NULL,
  `value` bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (`tenant_id`, `series`)
);
```

### honocube_write_guard

#### SQLite / Cloudflare D1 — `declareSqliteWriteGuardTable`

```ts
import { check, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

export const honocubeWriteGuard = sqliteTable("honocube_write_guard", {
  id: text("id").primaryKey(),
  ok: integer("ok").notNull(),
}, (t) => [
  check("honocube_write_guard_ok", sql`${t.ok} = 1`),
]);
```

```sql
CREATE TABLE "honocube_write_guard" (
  "id" text PRIMARY KEY,
  "ok" integer NOT NULL,
  CONSTRAINT "honocube_write_guard_ok" CHECK ("ok" = 1)
);
```

#### PostgreSQL — `declarePostgresWriteGuardTable`

```ts
import { check, integer, pgTable, text } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const honocubeWriteGuard = pgTable("honocube_write_guard", {
  id: text("id").primaryKey(),
  ok: integer("ok").notNull(),
}, (t) => [
  check("honocube_write_guard_ok", sql`${t.ok} = 1`),
]);
```

```sql
CREATE TABLE "honocube_write_guard" (
  "id" text PRIMARY KEY,
  "ok" integer NOT NULL,
  CONSTRAINT "honocube_write_guard_ok" CHECK ("ok" = 1)
);
```

#### MySQL — `declareMysqlWriteGuardTable`

```ts
import { check, int, mysqlTable, varchar } from "drizzle-orm/mysql-core";
import { sql } from "drizzle-orm";

export const honocubeWriteGuard = mysqlTable("honocube_write_guard", {
  id: varchar("id", { length: 191 }).primaryKey(),
  ok: int("ok").notNull(),
}, (t) => [
  check("honocube_write_guard_ok", sql`${t.ok} = 1`),
]);
```

```sql
CREATE TABLE `honocube_write_guard` (
  `id` varchar(191) PRIMARY KEY,
  `ok` int NOT NULL,
  CONSTRAINT `honocube_write_guard_ok` CHECK (`ok` = 1)
);
```
