{/* Generated from the schema factories — do not edit by hand. Regenerate with the owning package's scripts/generate-table-gists.mjs. */}

### tenant_domains

#### SQLite / Cloudflare D1 — `declareTenantDomainTable`

```ts
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const tenantDomains = sqliteTable("tenant_domains", {
  id: text("id").primaryKey(),
  domain: text("domain").notNull(),
  tenantId: text("tenant_id").notNull(),
  type: text("type").notNull(),
  status: text("status").notNull(),
  isPrimary: integer("is_primary", { mode: "boolean" }).notNull().default(false),
  verificationToken: text("verification_token").notNull(),
  dnsRecords: text("dns_records").notNull(),
  sslStatus: text("ssl_status").notNull(),
  verifiedAt: text("verified_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  hostProvider: text("host_provider"),
  hostId: text("host_id"),
  hostStatus: text("host_status"),
  error: text("error"),
}, (t) => [
  uniqueIndex("tenant_domains_domain_unique").on(t.domain),
  index("tenant_domains_tenant_idx").on(t.tenantId),
]);
```

```sql
CREATE TABLE "tenant_domains" (
  "id" text PRIMARY KEY,
  "domain" text NOT NULL,
  "tenant_id" text NOT NULL,
  "type" text NOT NULL,
  "status" text NOT NULL,
  "is_primary" integer NOT NULL DEFAULT false,
  "verification_token" text NOT NULL,
  "dns_records" text NOT NULL,
  "ssl_status" text NOT NULL,
  "verified_at" text NULL,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL,
  "host_provider" text NULL,
  "host_id" text NULL,
  "host_status" text NULL,
  "error" text NULL
);
CREATE UNIQUE INDEX "tenant_domains_domain_unique" ON "tenant_domains" ("domain");
CREATE INDEX "tenant_domains_tenant_idx" ON "tenant_domains" ("tenant_id");
```

#### PostgreSQL — `declareTenantDomainTable`

```ts
import { boolean, index, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const tenantDomains = pgTable("tenant_domains", {
  id: text("id").primaryKey(),
  domain: text("domain").notNull(),
  tenantId: text("tenant_id").notNull(),
  type: text("type").notNull(),
  status: text("status").notNull(),
  isPrimary: boolean("is_primary").notNull().default(false),
  verificationToken: text("verification_token").notNull(),
  dnsRecords: jsonb("dns_records").notNull(),
  sslStatus: text("ssl_status").notNull(),
  verifiedAt: timestamp("verified_at", { withTimezone: true, mode: "string" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull(),
  hostProvider: text("host_provider"),
  hostId: text("host_id"),
  hostStatus: text("host_status"),
  error: text("error"),
}, (t) => [
  uniqueIndex("tenant_domains_domain_unique").on(t.domain),
  index("tenant_domains_tenant_idx").on(t.tenantId),
]);
```

```sql
CREATE TABLE "tenant_domains" (
  "id" text PRIMARY KEY,
  "domain" text NOT NULL,
  "tenant_id" text NOT NULL,
  "type" text NOT NULL,
  "status" text NOT NULL,
  "is_primary" boolean NOT NULL DEFAULT false,
  "verification_token" text NOT NULL,
  "dns_records" jsonb NOT NULL,
  "ssl_status" text NOT NULL,
  "verified_at" timestamptz NULL,
  "created_at" timestamptz NOT NULL,
  "updated_at" timestamptz NOT NULL,
  "host_provider" text NULL,
  "host_id" text NULL,
  "host_status" text NULL,
  "error" text NULL
);
CREATE UNIQUE INDEX "tenant_domains_domain_unique" ON "tenant_domains" ("domain");
CREATE INDEX "tenant_domains_tenant_idx" ON "tenant_domains" ("tenant_id");
```

#### MySQL — `declareTenantDomainTable`

```ts
import { boolean, datetime, index, json, mysqlTable, text, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

export const tenantDomains = mysqlTable("tenant_domains", {
  id: varchar("id", { length: 64 }).primaryKey(),
  domain: varchar("domain", { length: 255 }).notNull(),
  tenantId: varchar("tenant_id", { length: 64 }).notNull(),
  type: varchar("type", { length: 32 }).notNull(),
  status: varchar("status", { length: 32 }).notNull(),
  isPrimary: boolean("is_primary").notNull().default(false),
  verificationToken: varchar("verification_token", { length: 191 }).notNull(),
  dnsRecords: json("dns_records").notNull(),
  sslStatus: varchar("ssl_status", { length: 32 }).notNull(),
  verifiedAt: datetime("verified_at", { fsp: 3 }),
  createdAt: datetime("created_at", { fsp: 3 }).notNull(),
  updatedAt: datetime("updated_at", { fsp: 3 }).notNull(),
  hostProvider: varchar("host_provider", { length: 64 }),
  hostId: varchar("host_id", { length: 191 }),
  hostStatus: varchar("host_status", { length: 32 }),
  error: text("error"),
}, (t) => [
  uniqueIndex("tenant_domains_domain_unique").on(t.domain),
  index("tenant_domains_tenant_idx").on(t.tenantId),
]);
```

```sql
CREATE TABLE `tenant_domains` (
  `id` varchar(64) PRIMARY KEY,
  `domain` varchar(255) NOT NULL,
  `tenant_id` varchar(64) NOT NULL,
  `type` varchar(32) NOT NULL,
  `status` varchar(32) NOT NULL,
  `is_primary` boolean NOT NULL DEFAULT false,
  `verification_token` varchar(191) NOT NULL,
  `dns_records` json NOT NULL,
  `ssl_status` varchar(32) NOT NULL,
  `verified_at` datetime(3) NULL,
  `created_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  `host_provider` varchar(64) NULL,
  `host_id` varchar(191) NULL,
  `host_status` varchar(32) NULL,
  `error` text NULL
);
CREATE UNIQUE INDEX `tenant_domains_domain_unique` ON `tenant_domains` (`domain`);
CREATE INDEX `tenant_domains_tenant_idx` ON `tenant_domains` (`tenant_id`);
```
