{/* Generated from the schema factories — do not edit by hand. Regenerate with the owning package's scripts/generate-table-gists.mjs. */}

### audit_logs

#### SQLite / Cloudflare D1 — `declareAuditTable`

```ts
import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const auditLogs = sqliteTable("audit_logs", {
  id: text("id").primaryKey(),
  resource: text("resource").notNull(),
  recordId: text("record_id").notNull(),
  action: text("action").notNull(),
  actorId: text("actor_id"),
  impersonatorId: text("impersonator_id"),
  source: text("source"),
  tenantId: text("tenant_id"),
  diff: text("diff"),
  oldData: text("old_data"),
  newData: text("new_data"),
  metadata: text("metadata"),
  ip: text("ip"),
  userAgent: text("user_agent"),
  timestamp: text("timestamp").notNull(),
}, (t) => [
  index("audit_logs_tenant_record_timestamp_idx").on(t.tenantId, t.resource, t.recordId, t.timestamp),
  index("audit_logs_record_idx").on(t.resource, t.recordId),
  index("audit_logs_timestamp_idx").on(t.timestamp),
]);
```

```sql
CREATE TABLE "audit_logs" (
  "id" text PRIMARY KEY,
  "resource" text NOT NULL,
  "record_id" text NOT NULL,
  "action" text NOT NULL,
  "actor_id" text,
  "impersonator_id" text,
  "source" text,
  "tenant_id" text,
  "diff" text,
  "old_data" text,
  "new_data" text,
  "metadata" text,
  "ip" text,
  "user_agent" text,
  "timestamp" text NOT NULL
);
CREATE INDEX "audit_logs_tenant_record_timestamp_idx" ON "audit_logs" ("tenant_id", "resource", "record_id", "timestamp");
CREATE INDEX "audit_logs_record_idx" ON "audit_logs" ("resource", "record_id");
CREATE INDEX "audit_logs_timestamp_idx" ON "audit_logs" ("timestamp");
```

#### PostgreSQL — `declareAuditTable`

```ts
import { index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const auditLogs = pgTable("audit_logs", {
  id: text("id").primaryKey(),
  resource: text("resource").notNull(),
  recordId: text("record_id").notNull(),
  action: text("action").notNull(),
  actorId: text("actor_id"),
  impersonatorId: text("impersonator_id"),
  source: text("source"),
  tenantId: text("tenant_id"),
  diff: jsonb("diff"),
  oldData: jsonb("old_data"),
  newData: jsonb("new_data"),
  metadata: jsonb("metadata"),
  ip: text("ip"),
  userAgent: text("user_agent"),
  timestamp: timestamp("timestamp", { withTimezone: true, mode: "string" }).notNull(),
}, (t) => [
  index("audit_logs_tenant_record_timestamp_idx").on(t.tenantId, t.resource, t.recordId, t.timestamp),
  index("audit_logs_record_idx").on(t.resource, t.recordId),
  index("audit_logs_timestamp_idx").on(t.timestamp),
]);
```

```sql
CREATE TABLE "audit_logs" (
  "id" text PRIMARY KEY,
  "resource" text NOT NULL,
  "record_id" text NOT NULL,
  "action" text NOT NULL,
  "actor_id" text,
  "impersonator_id" text,
  "source" text,
  "tenant_id" text,
  "diff" jsonb,
  "old_data" jsonb,
  "new_data" jsonb,
  "metadata" jsonb,
  "ip" text,
  "user_agent" text,
  "timestamp" timestamptz NOT NULL
);
CREATE INDEX "audit_logs_tenant_record_timestamp_idx" ON "audit_logs" ("tenant_id", "resource", "record_id", "timestamp");
CREATE INDEX "audit_logs_record_idx" ON "audit_logs" ("resource", "record_id");
CREATE INDEX "audit_logs_timestamp_idx" ON "audit_logs" ("timestamp");
```

#### MySQL — `declareAuditTable`

```ts
import { index, json, mysqlTable, text, timestamp, varchar } from "drizzle-orm/mysql-core";

export const auditLogs = mysqlTable("audit_logs", {
  id: varchar("id", { length: 64 }).primaryKey(),
  resource: varchar("resource", { length: 191 }).notNull(),
  recordId: varchar("record_id", { length: 64 }).notNull(),
  action: varchar("action", { length: 32 }).notNull(),
  actorId: varchar("actor_id", { length: 64 }),
  impersonatorId: varchar("impersonator_id", { length: 64 }),
  source: varchar("source", { length: 32 }),
  tenantId: varchar("tenant_id", { length: 64 }),
  diff: json("diff"),
  oldData: json("old_data"),
  newData: json("new_data"),
  metadata: json("metadata"),
  ip: varchar("ip", { length: 64 }),
  userAgent: text("user_agent"),
  timestamp: timestamp("timestamp").notNull(),
}, (t) => [
  index("audit_logs_tenant_record_timestamp_idx").on(t.tenantId, t.resource, t.recordId, t.timestamp),
  index("audit_logs_record_idx").on(t.resource, t.recordId),
  index("audit_logs_timestamp_idx").on(t.timestamp),
]);
```

```sql
CREATE TABLE `audit_logs` (
  `id` varchar(64) PRIMARY KEY,
  `resource` varchar(191) NOT NULL,
  `record_id` varchar(64) NOT NULL,
  `action` varchar(32) NOT NULL,
  `actor_id` varchar(64),
  `impersonator_id` varchar(64),
  `source` varchar(32),
  `tenant_id` varchar(64),
  `diff` json,
  `old_data` json,
  `new_data` json,
  `metadata` json,
  `ip` varchar(64),
  `user_agent` text,
  `timestamp` timestamp NOT NULL
);
CREATE INDEX `audit_logs_tenant_record_timestamp_idx` ON `audit_logs` (`tenant_id`, `resource`, `record_id`, `timestamp`);
CREATE INDEX `audit_logs_record_idx` ON `audit_logs` (`resource`, `record_id`);
CREATE INDEX `audit_logs_timestamp_idx` ON `audit_logs` (`timestamp`);
```
