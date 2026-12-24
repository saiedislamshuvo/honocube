/**
 * MySQL table factories for currencies and exchange rates.
 * The single column contract — `schema/mysql.sql` and the docs gist
 * are generated from these factories (scripts/generate-table-gists.mjs).
 *
 * Rates are exact `decimal(20, 10)` (plan decision): the stored
 * value is the decimal the operator supplied, not a binary float.
 * The port boundary stays `number`; the adapter converts. MySQL has
 * no partial indexes, so single-base enforcement here is the
 * adapter's transactional `setBaseCurrency` (PostgreSQL/SQLite also
 * carry a partial unique index).
 */

import {
  mysqlTable,
  varchar,
  int,
  boolean,
  decimal,
  timestamp,
  primaryKey,
} from "drizzle-orm/mysql-core";

export function declareCurrencyTable(name = "currencies") {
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

export function declareExchangeRateTable(name = "exchange_rates") {
  return mysqlTable(name, {
    from: varchar("from_code", { length: 16 }).notNull(),
    to: varchar("to_code", { length: 16 }).notNull(),
    rate: decimal("rate", { precision: 20, scale: 10 }).notNull(),
    inverseRate: decimal("inverse_rate", { precision: 20, scale: 10 }),
    source: varchar("source", { length: 191 }),
    updatedAt: timestamp("updated_at").notNull(),
  }, (table) => [primaryKey({ columns: [table.from, table.to] })]);
}

export type CurrencyTable = ReturnType<typeof declareCurrencyTable>;
export type ExchangeRateTable = ReturnType<typeof declareExchangeRateTable>;
