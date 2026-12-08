-- SQLite drizzle-kit-compatible pairs from src/schema/sqlite.ts.
CREATE TABLE IF NOT EXISTS currencies (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  symbol TEXT NOT NULL,
  decimals INTEGER NOT NULL DEFAULT 2,
  symbol_position TEXT,
  thousands_separator TEXT,
  decimal_separator TEXT,
  enabled INTEGER NOT NULL DEFAULT true,
  is_base INTEGER
);
CREATE TABLE IF NOT EXISTS exchange_rates (
  from_code TEXT NOT NULL,
  to_code TEXT NOT NULL,
  rate REAL NOT NULL,
  inverse_rate REAL,
  source TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (from_code, to_code)
);
