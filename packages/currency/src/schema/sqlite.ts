import { sqliteTable, text, integer, real, primaryKey } from "drizzle-orm/sqlite-core";

export function declareCurrencyTable(name = "currencies") {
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
  });
}

export function declareExchangeRateTable(name = "exchange_rates") {
  return sqliteTable(name, {
    from: text("from_code").notNull(),
    to: text("to_code").notNull(),
    rate: real("rate").notNull(),
    inverseRate: real("inverse_rate"),
    source: text("source"),
    updatedAt: text("updated_at").notNull(),
  }, (table) => [primaryKey({ columns: [table.from, table.to] })]);
}
