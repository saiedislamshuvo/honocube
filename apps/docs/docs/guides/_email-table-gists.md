{/* Generated from the schema factories — do not edit by hand. Regenerate with the owning package's scripts/generate-table-gists.mjs. */}

### email_templates

#### SQLite / Cloudflare D1 — `declareEmailTemplateTable`

```ts
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const emailTemplates = sqliteTable("email_templates", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  category: text("category").notNull(),
  subject: text("subject").notNull(),
  previewText: text("preview_text"),
  bodyHtml: text("body_html").notNull(),
  bodyText: text("body_text"),
  locale: text("locale"),
  translations: text("translations"),
  tokens: text("tokens"),
  senderName: text("sender_name"),
  senderEmail: text("sender_email"),
  replyTo: text("reply_to"),
  layoutId: text("layout_id"),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  tenantId: text("tenant_id"),
  createdAt: integer("created_at"),
  updatedAt: integer("updated_at"),
}, (t) => [
  index("email_templates_tenant_category_locale_idx").on(t.tenantId, t.category, t.locale),
]);
```

```sql
CREATE TABLE "email_templates" (
  "id" text PRIMARY KEY,
  "name" text NOT NULL,
  "description" text NULL,
  "category" text NOT NULL,
  "subject" text NOT NULL,
  "preview_text" text NULL,
  "body_html" text NOT NULL,
  "body_text" text NULL,
  "locale" text NULL,
  "translations" text NULL,
  "tokens" text NULL,
  "sender_name" text NULL,
  "sender_email" text NULL,
  "reply_to" text NULL,
  "layout_id" text NULL,
  "active" integer NOT NULL DEFAULT true,
  "tenant_id" text NULL,
  "created_at" integer NULL,
  "updated_at" integer NULL
);
CREATE INDEX "email_templates_tenant_category_locale_idx" ON "email_templates" ("tenant_id", "category", "locale");
```

#### PostgreSQL — `declareEmailTemplateTable`

```ts
import { bigint, boolean, index, jsonb, pgTable, text } from "drizzle-orm/pg-core";

export const emailTemplates = pgTable("email_templates", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  category: text("category").notNull(),
  subject: text("subject").notNull(),
  previewText: text("preview_text"),
  bodyHtml: text("body_html").notNull(),
  bodyText: text("body_text"),
  locale: text("locale"),
  translations: jsonb("translations"),
  tokens: jsonb("tokens"),
  senderName: text("sender_name"),
  senderEmail: text("sender_email"),
  replyTo: text("reply_to"),
  layoutId: text("layout_id"),
  active: boolean("active").notNull().default(true),
  tenantId: text("tenant_id"),
  createdAt: bigint("created_at", { mode: "number" }),
  updatedAt: bigint("updated_at", { mode: "number" }),
}, (t) => [
  index("email_templates_tenant_category_locale_idx").on(t.tenantId, t.category, t.locale),
]);
```

```sql
CREATE TABLE "email_templates" (
  "id" text PRIMARY KEY,
  "name" text NOT NULL,
  "description" text NULL,
  "category" text NOT NULL,
  "subject" text NOT NULL,
  "preview_text" text NULL,
  "body_html" text NOT NULL,
  "body_text" text NULL,
  "locale" text NULL,
  "translations" jsonb NULL,
  "tokens" jsonb NULL,
  "sender_name" text NULL,
  "sender_email" text NULL,
  "reply_to" text NULL,
  "layout_id" text NULL,
  "active" boolean NOT NULL DEFAULT true,
  "tenant_id" text NULL,
  "created_at" bigint NULL,
  "updated_at" bigint NULL
);
CREATE INDEX "email_templates_tenant_category_locale_idx" ON "email_templates" ("tenant_id", "category", "locale");
```

#### MySQL — `declareEmailTemplateTable`

```ts
import { bigint, boolean, index, json, mediumtext, mysqlTable, text, varchar } from "drizzle-orm/mysql-core";

export const emailTemplates = mysqlTable("email_templates", {
  id: varchar("id", { length: 64 }).primaryKey(),
  name: varchar("name", { length: 191 }).notNull(),
  description: text("description"),
  category: varchar("category", { length: 64 }).notNull(),
  subject: text("subject").notNull(),
  previewText: text("preview_text"),
  bodyHtml: mediumtext("body_html").notNull(),
  bodyText: mediumtext("body_text"),
  locale: varchar("locale", { length: 32 }),
  translations: json("translations"),
  tokens: json("tokens"),
  senderName: varchar("sender_name", { length: 191 }),
  senderEmail: varchar("sender_email", { length: 191 }),
  replyTo: varchar("reply_to", { length: 191 }),
  layoutId: varchar("layout_id", { length: 64 }),
  active: boolean("active").notNull().default(true),
  tenantId: varchar("tenant_id", { length: 64 }),
  createdAt: bigint("created_at", { mode: "number" }),
  updatedAt: bigint("updated_at", { mode: "number" }),
}, (t) => [
  index("email_templates_tenant_category_locale_idx").on(t.tenantId, t.category, t.locale),
]);
```

```sql
CREATE TABLE `email_templates` (
  `id` varchar(64) PRIMARY KEY,
  `name` varchar(191) NOT NULL,
  `description` text NULL,
  `category` varchar(64) NOT NULL,
  `subject` text NOT NULL,
  `preview_text` text NULL,
  `body_html` mediumtext NOT NULL,
  `body_text` mediumtext NULL,
  `locale` varchar(32) NULL,
  `translations` json NULL,
  `tokens` json NULL,
  `sender_name` varchar(191) NULL,
  `sender_email` varchar(191) NULL,
  `reply_to` varchar(191) NULL,
  `layout_id` varchar(64) NULL,
  `active` boolean NOT NULL DEFAULT true,
  `tenant_id` varchar(64) NULL,
  `created_at` bigint NULL,
  `updated_at` bigint NULL
);
CREATE INDEX `email_templates_tenant_category_locale_idx` ON `email_templates` (`tenant_id`, `category`, `locale`);
```
