{/* Generated from the schema factories — do not edit by hand. Regenerate with the owning package's scripts/generate-table-gists.mjs. */}

### automation_rules

#### SQLite / Cloudflare D1 — `declareAutomationRuleTable`

```ts
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const automationRules = sqliteTable("automation_rules", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  resource: text("resource").notNull(),
  event: text("event"),
  fromState: text("from_state"),
  toState: text("to_state"),
  conditions: text("conditions"),
  matchAll: integer("match_all", { mode: "boolean" }),
  conditionGroups: text("condition_groups"),
  conditionGroupsMatchAll: integer("condition_groups_match_all", { mode: "boolean" }),
  actions: text("actions").notNull(),
  tenantId: text("tenant_id"),
}, (t) => [
  index("automation_rules_resource_enabled_idx").on(t.resource, t.enabled),
]);
```

```sql
CREATE TABLE "automation_rules" (
  "id" text PRIMARY KEY,
  "name" text NOT NULL,
  "description" text NULL,
  "enabled" integer NOT NULL DEFAULT true,
  "resource" text NOT NULL,
  "event" text NULL,
  "from_state" text NULL,
  "to_state" text NULL,
  "conditions" text NULL,
  "match_all" integer NULL,
  "condition_groups" text NULL,
  "condition_groups_match_all" integer NULL,
  "actions" text NOT NULL,
  "tenant_id" text NULL
);
CREATE INDEX "automation_rules_resource_enabled_idx" ON "automation_rules" ("resource", "enabled");
```

#### PostgreSQL — `declareAutomationRuleTable`

```ts
import { boolean, index, jsonb, pgTable, text } from "drizzle-orm/pg-core";

export const automationRules = pgTable("automation_rules", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  enabled: boolean("enabled").notNull().default(true),
  resource: text("resource").notNull(),
  event: text("event"),
  fromState: text("from_state"),
  toState: text("to_state"),
  conditions: jsonb("conditions"),
  matchAll: boolean("match_all"),
  conditionGroups: jsonb("condition_groups"),
  conditionGroupsMatchAll: boolean("condition_groups_match_all"),
  actions: jsonb("actions").notNull(),
  tenantId: text("tenant_id"),
}, (t) => [
  index("automation_rules_resource_enabled_idx").on(t.resource, t.enabled),
]);
```

```sql
CREATE TABLE "automation_rules" (
  "id" text PRIMARY KEY,
  "name" text NOT NULL,
  "description" text NULL,
  "enabled" boolean NOT NULL DEFAULT true,
  "resource" text NOT NULL,
  "event" text NULL,
  "from_state" text NULL,
  "to_state" text NULL,
  "conditions" jsonb NULL,
  "match_all" boolean NULL,
  "condition_groups" jsonb NULL,
  "condition_groups_match_all" boolean NULL,
  "actions" jsonb NOT NULL,
  "tenant_id" text NULL
);
CREATE INDEX "automation_rules_resource_enabled_idx" ON "automation_rules" ("resource", "enabled");
```

#### MySQL — `declareAutomationRuleTable`

```ts
import { boolean, index, json, mysqlTable, text, varchar } from "drizzle-orm/mysql-core";

export const automationRules = mysqlTable("automation_rules", {
  id: varchar("id", { length: 64 }).primaryKey(),
  name: varchar("name", { length: 191 }).notNull(),
  description: text("description"),
  enabled: boolean("enabled").notNull().default(true),
  resource: varchar("resource", { length: 191 }).notNull(),
  event: varchar("event", { length: 64 }),
  fromState: varchar("from_state", { length: 64 }),
  toState: varchar("to_state", { length: 64 }),
  conditions: json("conditions"),
  matchAll: boolean("match_all"),
  conditionGroups: json("condition_groups"),
  conditionGroupsMatchAll: boolean("condition_groups_match_all"),
  actions: json("actions").notNull(),
  tenantId: varchar("tenant_id", { length: 64 }),
}, (t) => [
  index("automation_rules_resource_enabled_idx").on(t.resource, t.enabled),
]);
```

```sql
CREATE TABLE `automation_rules` (
  `id` varchar(64) PRIMARY KEY,
  `name` varchar(191) NOT NULL,
  `description` text NULL,
  `enabled` boolean NOT NULL DEFAULT true,
  `resource` varchar(191) NOT NULL,
  `event` varchar(64) NULL,
  `from_state` varchar(64) NULL,
  `to_state` varchar(64) NULL,
  `conditions` json NULL,
  `match_all` boolean NULL,
  `condition_groups` json NULL,
  `condition_groups_match_all` boolean NULL,
  `actions` json NOT NULL,
  `tenant_id` varchar(64) NULL
);
CREATE INDEX `automation_rules_resource_enabled_idx` ON `automation_rules` (`resource`, `enabled`);
```

### automation_runs

#### SQLite / Cloudflare D1 — `declareAutomationRunTable`

```ts
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const automationRuns = sqliteTable("automation_runs", {
  id: text("id").primaryKey(),
  ruleId: text("rule_id").notNull(),
  ruleName: text("rule_name").notNull(),
  triggerEvent: text("trigger_event").notNull(),
  resource: text("resource").notNull(),
  recordId: text("record_id"),
  status: text("status").notNull(),
  timestamp: integer("timestamp").notNull(),
  actionsExecuted: integer("actions_executed").notNull().default(0),
  actionDetails: text("action_details"),
  tenantId: text("tenant_id"),
}, (t) => [
  index("automation_runs_tenant_timestamp_idx").on(t.tenantId, t.timestamp),
]);
```

```sql
CREATE TABLE "automation_runs" (
  "id" text PRIMARY KEY,
  "rule_id" text NOT NULL,
  "rule_name" text NOT NULL,
  "trigger_event" text NOT NULL,
  "resource" text NOT NULL,
  "record_id" text NULL,
  "status" text NOT NULL,
  "timestamp" integer NOT NULL,
  "actions_executed" integer NOT NULL DEFAULT 0,
  "action_details" text NULL,
  "tenant_id" text NULL
);
CREATE INDEX "automation_runs_tenant_timestamp_idx" ON "automation_runs" ("tenant_id", "timestamp");
```

#### PostgreSQL — `declareAutomationRunTable`

```ts
import { bigint, index, integer, jsonb, pgTable, text } from "drizzle-orm/pg-core";

export const automationRuns = pgTable("automation_runs", {
  id: text("id").primaryKey(),
  ruleId: text("rule_id").notNull(),
  ruleName: text("rule_name").notNull(),
  triggerEvent: text("trigger_event").notNull(),
  resource: text("resource").notNull(),
  recordId: text("record_id"),
  status: text("status").notNull(),
  timestamp: bigint("timestamp", { mode: "number" }).notNull(),
  actionsExecuted: integer("actions_executed").notNull().default(0),
  actionDetails: jsonb("action_details"),
  tenantId: text("tenant_id"),
}, (t) => [
  index("automation_runs_tenant_timestamp_idx").on(t.tenantId, t.timestamp),
]);
```

```sql
CREATE TABLE "automation_runs" (
  "id" text PRIMARY KEY,
  "rule_id" text NOT NULL,
  "rule_name" text NOT NULL,
  "trigger_event" text NOT NULL,
  "resource" text NOT NULL,
  "record_id" text NULL,
  "status" text NOT NULL,
  "timestamp" bigint NOT NULL,
  "actions_executed" integer NOT NULL DEFAULT 0,
  "action_details" jsonb NULL,
  "tenant_id" text NULL
);
CREATE INDEX "automation_runs_tenant_timestamp_idx" ON "automation_runs" ("tenant_id", "timestamp");
```

#### MySQL — `declareAutomationRunTable`

```ts
import { bigint, index, int, json, mysqlTable, varchar } from "drizzle-orm/mysql-core";

export const automationRuns = mysqlTable("automation_runs", {
  id: varchar("id", { length: 64 }).primaryKey(),
  ruleId: varchar("rule_id", { length: 64 }).notNull(),
  ruleName: varchar("rule_name", { length: 191 }).notNull(),
  triggerEvent: varchar("trigger_event", { length: 64 }).notNull(),
  resource: varchar("resource", { length: 191 }).notNull(),
  recordId: varchar("record_id", { length: 64 }),
  status: varchar("status", { length: 32 }).notNull(),
  timestamp: bigint("timestamp", { mode: "number" }).notNull(),
  actionsExecuted: int("actions_executed").notNull().default(0),
  actionDetails: json("action_details"),
  tenantId: varchar("tenant_id", { length: 64 }),
}, (t) => [
  index("automation_runs_tenant_timestamp_idx").on(t.tenantId, t.timestamp),
]);
```

```sql
CREATE TABLE `automation_runs` (
  `id` varchar(64) PRIMARY KEY,
  `rule_id` varchar(64) NOT NULL,
  `rule_name` varchar(191) NOT NULL,
  `trigger_event` varchar(64) NOT NULL,
  `resource` varchar(191) NOT NULL,
  `record_id` varchar(64) NULL,
  `status` varchar(32) NOT NULL,
  `timestamp` bigint NOT NULL,
  `actions_executed` int NOT NULL DEFAULT 0,
  `action_details` json NULL,
  `tenant_id` varchar(64) NULL
);
CREATE INDEX `automation_runs_tenant_timestamp_idx` ON `automation_runs` (`tenant_id`, `timestamp`);
```
