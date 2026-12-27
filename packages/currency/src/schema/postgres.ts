/**
 * PostgreSQL table factories for currencies and exchange rates.
 * The single column contract — `schema/postgres.sql` and the docs gist
 * are generated from these factories (scripts/generate-table-gists.mjs).
 *
 * Rates are exact `numeric(20, 10)` (plan decision): the stored value
 * is the decimal the operator supplied, not a binary float. The port
 * boundary is `DecimalString`; the adapter converts. One base currency is
 * enforced by a partial unique index (MySQL has no partial indexes —
 * there the adapter's transactional setBaseCurrency is the guard).
 */

import {
  pgTable,
  text,
  integer,
  boolean,
  numeric,
  timestamp,
  primaryKey,
  uniqueIndex,
} from "drizzle-orm/pg-core";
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
  return pgTable(name, {
    code: text("code").primaryKey(),
    name: text("name").notNull(),
    symbol: text("symbol").notNull(),
    decimals: integer("decimals").notNull().default(2),
    symbolPosition: text("symbol_position"),
    thousandsSeparator: text("thousands_separator"),
    decimalSeparator: text("decimal_separator"),
    enabled: boolean("enabled").notNull().default(true),
    isBase: boolean("is_base"),
  }, (table) => [
    // At most one base currency, enforced by the database.
    uniqueIndex(`${name}_base_unique`).on(table.isBase).where(sql`${table.isBase} = true`),
  ]);
}

export function declareExchangeRateTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("exchange_rates", nameOrOptions, options);
  return pgTable(name, {
    from: text("from_code").notNull(),
    to: text("to_code").notNull(),
    rate: numeric("rate", { precision: 20, scale: 10 }).notNull(),
    inverseRate: numeric("inverse_rate", { precision: 20, scale: 10 }),
    effectiveDate: text("effective_date").notNull(), // YYYY-MM-DD; lookup = latest on/before
    source: text("source"),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull(),
  }, (table) => [primaryKey({ columns: [table.from, table.to, table.effectiveDate] })]);
}

export type CurrencyTable = ReturnType<typeof declareCurrencyTable>;
export type ExchangeRateTable = ReturnType<typeof declareExchangeRateTable>;
