/**
 * MySQL table factories for currencies and exchange rates.
 * The single column contract — `schema/mysql.sql` and the docs gist
 * are generated from these factories (scripts/generate-table-gists.mjs).
 *
 * Rates are exact `decimal(20, 10)` (plan decision): the stored
 * value is the decimal the operator supplied, not a binary float.
 * The port boundary is `DecimalString`; the adapter converts. MySQL has
 * no partial indexes, so single-base enforcement here is the
 * adapter's transactional `setBaseCurrency` (PostgreSQL/SQLite also
 * carry a partial unique index).
 * Instant columns are `datetime(3)`, never `timestamp`: the canonical
 * value is a UTC ISO instant, and MySQL TIMESTAMP converts through
 * the session time zone, caps at 2038, and (without fsp) drops
 * milliseconds — all live-verified. DATETIME(3) stores the UTC wall
 * time Drizzle's date-mode mapper writes/reads, ms-exact, to 9999.
 */

import {
  mysqlTable,
  varchar,
  int,
  boolean,
  decimal,
  datetime,
  primaryKey,
} from "drizzle-orm/mysql-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareCurrencyTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("currencies", nameOrOptions, options);
  return mysqlTable(name, {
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
}

export function declareExchangeRateTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("exchange_rates", nameOrOptions, options);
  return mysqlTable(name, {
    from: varchar("from_code", { length: 16 }).notNull(),
    to: varchar("to_code", { length: 16 }).notNull(),
    rate: decimal("rate", { precision: 20, scale: 10 }).notNull(),
    inverseRate: decimal("inverse_rate", { precision: 20, scale: 10 }),
    effectiveDate: varchar("effective_date", { length: 10 }).notNull(), // YYYY-MM-DD; lookup = latest on/before
    source: varchar("source", { length: 191 }),
    updatedAt: datetime("updated_at", { fsp: 3 }).notNull(),
  }, (table) => [primaryKey({ columns: [table.from, table.to, table.effectiveDate] })]);
}

export type CurrencyTable = ReturnType<typeof declareCurrencyTable>;
export type ExchangeRateTable = ReturnType<typeof declareExchangeRateTable>;
