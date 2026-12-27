{/* Generated from the schema factories — do not edit by hand. Regenerate with the owning package's scripts/generate-table-gists.mjs. */}

### notifications

#### SQLite / Cloudflare D1 — `declareNotificationTable`

```ts
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const notifications = sqliteTable("notifications", {
  id: text("id").primaryKey(),
  recipientId: text("recipient_id").notNull(),
  ruleId: text("rule_id"),
  title: text("title").notNull(),
  body: text("body").notNull(),
  severity: text("severity").notNull().default("info"),
  resource: text("resource"),
  recordId: text("record_id"),
  data: text("data"),
  read: integer("read", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at").notNull(),
  tenantId: text("tenant_id"),
}, (t) => [
  index("notifications_tenant_recipient_read_created_idx").on(t.tenantId, t.recipientId, t.read, t.createdAt),
]);
```

```sql
CREATE TABLE "notifications" (
  "id" text PRIMARY KEY,
  "recipient_id" text NOT NULL,
  "rule_id" text NULL,
  "title" text NOT NULL,
  "body" text NOT NULL,
  "severity" text NOT NULL DEFAULT 'info',
  "resource" text NULL,
  "record_id" text NULL,
  "data" text NULL,
  "read" integer NOT NULL DEFAULT false,
  "created_at" integer NOT NULL,
  "tenant_id" text NULL
);
CREATE INDEX "notifications_tenant_recipient_read_created_idx" ON "notifications" ("tenant_id", "recipient_id", "read", "created_at");
```

#### PostgreSQL — `declareNotificationTable`

```ts
import { bigint, boolean, index, jsonb, pgTable, text } from "drizzle-orm/pg-core";

export const notifications = pgTable("notifications", {
  id: text("id").primaryKey(),
  recipientId: text("recipient_id").notNull(),
  ruleId: text("rule_id"),
  title: text("title").notNull(),
  body: text("body").notNull(),
  severity: text("severity").notNull().default("info"),
  resource: text("resource"),
  recordId: text("record_id"),
  data: jsonb("data"),
  read: boolean("read").notNull().default(false),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  tenantId: text("tenant_id"),
}, (t) => [
  index("notifications_tenant_recipient_read_created_idx").on(t.tenantId, t.recipientId, t.read, t.createdAt),
]);
```

```sql
CREATE TABLE "notifications" (
  "id" text PRIMARY KEY,
  "recipient_id" text NOT NULL,
  "rule_id" text NULL,
  "title" text NOT NULL,
  "body" text NOT NULL,
  "severity" text NOT NULL DEFAULT 'info',
  "resource" text NULL,
  "record_id" text NULL,
  "data" jsonb NULL,
  "read" boolean NOT NULL DEFAULT false,
  "created_at" bigint NOT NULL,
  "tenant_id" text NULL
);
CREATE INDEX "notifications_tenant_recipient_read_created_idx" ON "notifications" ("tenant_id", "recipient_id", "read", "created_at");
```

#### MySQL — `declareNotificationTable`

```ts
import { bigint, boolean, index, json, mediumtext, mysqlTable, text, varchar } from "drizzle-orm/mysql-core";

export const notifications = mysqlTable("notifications", {
  id: varchar("id", { length: 64 }).primaryKey(),
  recipientId: varchar("recipient_id", { length: 191 }).notNull(),
  ruleId: varchar("rule_id", { length: 64 }),
  title: text("title").notNull(),
  body: mediumtext("body").notNull(),
  severity: varchar("severity", { length: 32 }).notNull().default("info"),
  resource: varchar("resource", { length: 191 }),
  recordId: varchar("record_id", { length: 64 }),
  data: json("data"),
  read: boolean("read").notNull().default(false),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  tenantId: varchar("tenant_id", { length: 64 }),
}, (t) => [
  index("notifications_tenant_recipient_read_created_idx").on(t.tenantId, t.recipientId, t.read, t.createdAt),
]);
```

```sql
CREATE TABLE `notifications` (
  `id` varchar(64) PRIMARY KEY,
  `recipient_id` varchar(191) NOT NULL,
  `rule_id` varchar(64) NULL,
  `title` text NOT NULL,
  `body` mediumtext NOT NULL,
  `severity` varchar(32) NOT NULL DEFAULT 'info',
  `resource` varchar(191) NULL,
  `record_id` varchar(64) NULL,
  `data` json NULL,
  `read` boolean NOT NULL DEFAULT false,
  `created_at` bigint NOT NULL,
  `tenant_id` varchar(64) NULL
);
CREATE INDEX `notifications_tenant_recipient_read_created_idx` ON `notifications` (`tenant_id`, `recipient_id`, `read`, `created_at`);
```

### notification_rules

#### SQLite / Cloudflare D1 — `declareNotificationRuleTable`

```ts
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const notificationRules = sqliteTable("notification_rules", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  resource: text("resource").notNull(),
  event: text("event"),
  conditions: text("conditions"),
  audience: text("audience").notNull(),
  matchAll: integer("match_all", { mode: "boolean" }),
  template: text("template").notNull(),
  channels: text("channels").notNull(),
  tenantId: text("tenant_id"),
}, (t) => [
  index("notification_rules_resource_enabled_idx").on(t.resource, t.enabled),
]);
```

```sql
CREATE TABLE "notification_rules" (
  "id" text PRIMARY KEY,
  "name" text NOT NULL,
  "description" text NULL,
  "enabled" integer NOT NULL DEFAULT true,
  "resource" text NOT NULL,
  "event" text NULL,
  "conditions" text NULL,
  "audience" text NOT NULL,
  "match_all" integer NULL,
  "template" text NOT NULL,
  "channels" text NOT NULL,
  "tenant_id" text NULL
);
CREATE INDEX "notification_rules_resource_enabled_idx" ON "notification_rules" ("resource", "enabled");
```

#### PostgreSQL — `declareNotificationRuleTable`

```ts
import { boolean, index, jsonb, pgTable, text } from "drizzle-orm/pg-core";

export const notificationRules = pgTable("notification_rules", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  enabled: boolean("enabled").notNull().default(true),
  resource: text("resource").notNull(),
  event: text("event"),
  conditions: jsonb("conditions"),
  audience: jsonb("audience").notNull(),
  matchAll: boolean("match_all"),
  template: jsonb("template").notNull(),
  channels: jsonb("channels").notNull(),
  tenantId: text("tenant_id"),
}, (t) => [
  index("notification_rules_resource_enabled_idx").on(t.resource, t.enabled),
]);
```

```sql
CREATE TABLE "notification_rules" (
  "id" text PRIMARY KEY,
  "name" text NOT NULL,
  "description" text NULL,
  "enabled" boolean NOT NULL DEFAULT true,
  "resource" text NOT NULL,
  "event" text NULL,
  "conditions" jsonb NULL,
  "audience" jsonb NOT NULL,
  "match_all" boolean NULL,
  "template" jsonb NOT NULL,
  "channels" jsonb NOT NULL,
  "tenant_id" text NULL
);
CREATE INDEX "notification_rules_resource_enabled_idx" ON "notification_rules" ("resource", "enabled");
```

#### MySQL — `declareNotificationRuleTable`

```ts
import { boolean, index, json, mysqlTable, text, varchar } from "drizzle-orm/mysql-core";

export const notificationRules = mysqlTable("notification_rules", {
  id: varchar("id", { length: 64 }).primaryKey(),
  name: varchar("name", { length: 191 }).notNull(),
  description: text("description"),
  enabled: boolean("enabled").notNull().default(true),
  resource: varchar("resource", { length: 191 }).notNull(),
  event: varchar("event", { length: 64 }),
  conditions: json("conditions"),
  audience: json("audience").notNull(),
  matchAll: boolean("match_all"),
  template: json("template").notNull(),
  channels: json("channels").notNull(),
  tenantId: varchar("tenant_id", { length: 64 }),
}, (t) => [
  index("notification_rules_resource_enabled_idx").on(t.resource, t.enabled),
]);
```

```sql
CREATE TABLE `notification_rules` (
  `id` varchar(64) PRIMARY KEY,
  `name` varchar(191) NOT NULL,
  `description` text NULL,
  `enabled` boolean NOT NULL DEFAULT true,
  `resource` varchar(191) NOT NULL,
  `event` varchar(64) NULL,
  `conditions` json NULL,
  `audience` json NOT NULL,
  `match_all` boolean NULL,
  `template` json NOT NULL,
  `channels` json NOT NULL,
  `tenant_id` varchar(64) NULL
);
CREATE INDEX `notification_rules_resource_enabled_idx` ON `notification_rules` (`resource`, `enabled`);
```
