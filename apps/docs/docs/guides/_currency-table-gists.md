{/* Generated from the schema factories — do not edit by hand. Regenerate with the owning package's scripts/generate-table-gists.mjs. */}

### currencies

#### SQLite / Cloudflare D1 — `declareCurrencyTable`

```ts
import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

export const currencies = sqliteTable("currencies", {
  code: text("code").primaryKey(),
  name: text("name").notNull(),
  symbol: text("symbol").notNull(),
  decimals: integer("decimals").notNull().default(2),
  symbolPosition: text("symbol_position"),
  thousandsSeparator: text("thousands_separator"),
  decimalSeparator: text("decimal_separator"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  isBase: integer("is_base", { mode: "boolean" }),
}, (t) => [
  uniqueIndex("currencies_base_unique").on(t.isBase).where(sql`${t.isBase} = 1`),
]);
```

```sql
CREATE TABLE "currencies" (
  "code" text PRIMARY KEY,
  "name" text NOT NULL,
  "symbol" text NOT NULL,
  "decimals" integer NOT NULL DEFAULT 2,
  "symbol_position" text NULL,
  "thousands_separator" text NULL,
  "decimal_separator" text NULL,
  "enabled" integer NOT NULL DEFAULT true,
  "is_base" integer NULL
);
CREATE UNIQUE INDEX "currencies_base_unique" ON "currencies" ("is_base") WHERE "is_base" = 1;
```

#### PostgreSQL — `declareCurrencyTable`

```ts
import { boolean, integer, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const currencies = pgTable("currencies", {
  code: text("code").primaryKey(),
  name: text("name").notNull(),
  symbol: text("symbol").notNull(),
  decimals: integer("decimals").notNull().default(2),
  symbolPosition: text("symbol_position"),
  thousandsSeparator: text("thousands_separator"),
  decimalSeparator: text("decimal_separator"),
  enabled: boolean("enabled").notNull().default(true),
  isBase: boolean("is_base"),
}, (t) => [
  uniqueIndex("currencies_base_unique").on(t.isBase).where(sql`${t.isBase} = true`),
]);
```

```sql
CREATE TABLE "currencies" (
  "code" text PRIMARY KEY,
  "name" text NOT NULL,
  "symbol" text NOT NULL,
  "decimals" integer NOT NULL DEFAULT 2,
  "symbol_position" text NULL,
  "thousands_separator" text NULL,
  "decimal_separator" text NULL,
  "enabled" boolean NOT NULL DEFAULT true,
  "is_base" boolean NULL
);
CREATE UNIQUE INDEX "currencies_base_unique" ON "currencies" ("is_base") WHERE "is_base" = true;
```

#### MySQL — `declareCurrencyTable`

```ts
import { boolean, int, mysqlTable, varchar } from "drizzle-orm/mysql-core";

export const currencies = mysqlTable("currencies", {
  code: varchar("code", { length: 16 }).primaryKey(),
  name: varchar("name", { length: 191 }).notNull(),
  symbol: varchar("symbol", { length: 16 }).notNull(),
  decimals: int("decimals").notNull().default(2),
  symbolPosition: varchar("symbol_position", { length: 16 }),
  thousandsSeparator: varchar("thousands_separator", { length: 8 }),
  decimalSeparator: varchar("decimal_separator", { length: 8 }),
  enabled: boolean("enabled").notNull().default(true),
  isBase: boolean("is_base"),
});
```

```sql
CREATE TABLE `currencies` (
  `code` varchar(16) PRIMARY KEY,
  `name` varchar(191) NOT NULL,
  `symbol` varchar(16) NOT NULL,
  `decimals` int NOT NULL DEFAULT 2,
  `symbol_position` varchar(16) NULL,
  `thousands_separator` varchar(8) NULL,
  `decimal_separator` varchar(8) NULL,
  `enabled` boolean NOT NULL DEFAULT true,
  `is_base` boolean NULL
);
```

### exchange_rates

#### SQLite / Cloudflare D1 — `declareExchangeRateTable`

```ts
import { primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const exchangeRates = sqliteTable("exchange_rates", {
  from: text("from_code").notNull(),
  to: text("to_code").notNull(),
  rate: real("rate").notNull(),
  inverseRate: real("inverse_rate"),
  effectiveDate: text("effective_date").notNull(),
  source: text("source"),
  updatedAt: text("updated_at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.from, t.to, t.effectiveDate] }),
]);
```

```sql
CREATE TABLE "exchange_rates" (
  "from_code" text NOT NULL,
  "to_code" text NOT NULL,
  "rate" real NOT NULL,
  "inverse_rate" real NULL,
  "effective_date" text NOT NULL,
  "source" text NULL,
  "updated_at" text NOT NULL,
  PRIMARY KEY ("from_code", "to_code", "effective_date")
);
```

#### PostgreSQL — `declareExchangeRateTable`

```ts
import { numeric, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

export const exchangeRates = pgTable("exchange_rates", {
  from: text("from_code").notNull(),
  to: text("to_code").notNull(),
  rate: numeric("rate", { precision: 20, scale: 10 }).notNull(),
  inverseRate: numeric("inverse_rate", { precision: 20, scale: 10 }),
  effectiveDate: text("effective_date").notNull(),
  source: text("source"),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull(),
}, (t) => [
  primaryKey({ columns: [t.from, t.to, t.effectiveDate] }),
]);
```

```sql
CREATE TABLE "exchange_rates" (
  "from_code" text NOT NULL,
  "to_code" text NOT NULL,
  "rate" numeric(20, 10) NOT NULL,
  "inverse_rate" numeric(20, 10) NULL,
  "effective_date" text NOT NULL,
  "source" text NULL,
  "updated_at" timestamptz NOT NULL,
  PRIMARY KEY ("from_code", "to_code", "effective_date")
);
```

#### MySQL — `declareExchangeRateTable`

```ts
import { datetime, decimal, mysqlTable, primaryKey, varchar } from "drizzle-orm/mysql-core";

export const exchangeRates = mysqlTable("exchange_rates", {
  from: varchar("from_code", { length: 16 }).notNull(),
  to: varchar("to_code", { length: 16 }).notNull(),
  rate: decimal("rate", { precision: 20, scale: 10 }).notNull(),
  inverseRate: decimal("inverse_rate", { precision: 20, scale: 10 }),
  effectiveDate: varchar("effective_date", { length: 10 }).notNull(),
  source: varchar("source", { length: 191 }),
  updatedAt: datetime("updated_at", { fsp: 3 }).notNull(),
}, (t) => [
  primaryKey({ columns: [t.from, t.to, t.effectiveDate] }),
]);
```

```sql
CREATE TABLE `exchange_rates` (
  `from_code` varchar(16) NOT NULL,
  `to_code` varchar(16) NOT NULL,
  `rate` decimal(20, 10) NOT NULL,
  `inverse_rate` decimal(20, 10) NULL,
  `effective_date` varchar(10) NOT NULL,
  `source` varchar(191) NULL,
  `updated_at` datetime(3) NOT NULL,
  PRIMARY KEY (`from_code`, `to_code`, `effective_date`)
);
```
