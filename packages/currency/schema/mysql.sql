-- Generated from @honocube/currency/schema/mysql (declareCurrencyTable / declareExchangeRateTable)
-- by scripts/generate-table-gists.mjs — do not edit by hand.
-- Copy into your migration; Honocube never creates these tables.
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
