/**
 * SQLite / Cloudflare D1 table factories for currencies and rates.
 * The single column contract — `schema/sqlite.sql` and the docs gist
 * are generated from these factories (scripts/generate-table-gists.mjs).
 *
 * SQLite has no exact decimal type, so rates are exact decimal
 * `text` here (PostgreSQL/MySQL use numeric/decimal(20, 10)) —
 * never `real`, which would store a binary float. The port
 * boundary is `DecimalString` either way. One base currency is
 * enforced by a partial unique index.
 */
import {
  sqliteTable,
  text,
  integer,
  primaryKey,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareCurrencyTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("currencies", nameOrOptions, options);
  return sqliteTable(name, {
    code: text("code").primaryKey(),
    name: text("name").notNull(),
    symbol: text("symbol").notNull(),
    decimals: integer("decimals").notNull().default(2),
    symbolPosition: text("symbol_position"),
    thousandsSeparator: text("thousands_separator"),
    decimalSeparator: text("decimal_separator"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    isBase: integer("is_base", { mode: "boolean" }),
  }, (table) => [
    // At most one base currency, enforced by the database.
    uniqueIndex(`${name}_base_unique`).on(table.isBase).where(sql`${table.isBase} = 1`),
  ]);
}

export function declareExchangeRateTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("exchange_rates", nameOrOptions, options);
  return sqliteTable(name, {
    from: text("from_code").notNull(),
    to: text("to_code").notNull(),
    rate: text("rate").notNull(), // exact DecimalString text, never REAL
    inverseRate: text("inverse_rate"),
    effectiveDate: text("effective_date").notNull(), // YYYY-MM-DD; lookup = latest on/before
    source: text("source"),
    updatedAt: text("updated_at").notNull(),
  }, (table) => [primaryKey({ columns: [table.from, table.to, table.effectiveDate] })]);
}

export type CurrencyTable = ReturnType<typeof declareCurrencyTable>;
export type ExchangeRateTable = ReturnType<typeof declareExchangeRateTable>;
