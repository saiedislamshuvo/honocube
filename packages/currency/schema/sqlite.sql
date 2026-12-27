-- Generated from @honocube/currency/schema/sqlite (declareCurrencyTable / declareExchangeRateTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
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
