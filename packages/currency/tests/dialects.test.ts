import { describe, it, expect, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { drizzle as drizzleMysqlProxy } from "drizzle-orm/mysql-proxy";
// Shared Phase 0 foundation: gist derivation + dialect harness live
// with the kernel package; plugin tests reuse them (dev-time only,
// no runtime dependency on @honocube/api).
import {
  deriveTableGist,
  renderTableGistsMarkdown,
} from "../../api/src/schema/gists.js";
import {
  setupDialect,
  dialectLabel,
  type DialectHarness,
} from "../../api/tests/fixtures/dialect-harness.js";
import {
  createDrizzleCurrencyStore,
  createDrizzleExchangeRateStore,
} from "../src/drizzle.js";
import {
  declareCurrencyTable as sqliteCurrencies,
  declareExchangeRateTable as sqliteRates,
} from "../src/schema/sqlite.js";
import {
  declareCurrencyTable as postgresCurrencies,
  declareExchangeRateTable as postgresRates,
} from "../src/schema/postgres.js";
import {
  declareCurrencyTable as mysqlCurrencies,
  declareExchangeRateTable as mysqlRates,
} from "../src/schema/mysql.js";
import { createCurrencyPlugin } from "../src/plugin.js";

/**
 * Table-ports Phase 3 dialect matrix for currency.
 * Tiers, labelled honestly: sqlite live, postgresql live via pglite,
 * d1 live via miniflare (optional scratch drivers, skipped by name
 * when absent), mysql SIMULATED/SQL-generation only (mysql-proxy
 * packet handler — no live MySQL in this environment).
 * Rates: exact numeric/decimal(20,10) on pg/mysql, exact decimal
 * text on sqlite (never real).
 */
const here = dirname(fileURLToPath(import.meta.url));
const gists = [
  deriveTableGist("currency", "sqlite", "declareCurrencyTable", sqliteCurrencies()),
  deriveTableGist("currency", "postgresql", "declareCurrencyTable", postgresCurrencies()),
  deriveTableGist("currency", "mysql", "declareCurrencyTable", mysqlCurrencies()),
  deriveTableGist("currency", "sqlite", "declareExchangeRateTable", sqliteRates()),
  deriveTableGist("currency", "postgresql", "declareExchangeRateTable", postgresRates()),
  deriveTableGist("currency", "mysql", "declareExchangeRateTable", mysqlRates()),
];
const gistSql = (dialect: string) =>
  gists.filter((g) => g.dialect === dialect).map((g) => g.sql).join("\n");

describe("currency table gists", () => {
  it("shipped schema SQL and docs partial match the factory derivation", () => {
    for (const [dialect, label] of [
      ["sqlite", "sqlite"],
      ["postgresql", "postgres"],
      ["mysql", "mysql"],
    ] as const) {
      const file = readFileSync(resolve(here, `../schema/${label}.sql`), "utf8");
      expect(file).toContain(gistSql(dialect));
      expect(file).toContain("do not edit by hand");
    }
    const partial = readFileSync(
      resolve(here, "../../../apps/docs/docs/guides/_currency-table-gists.md"),
      "utf8"
    );
    expect(partial).toBe(renderTableGistsMarkdown(gists));
  });

  it("rates are exact decimal and base is partial-unique where supported (SIMULATED tier shape)", () => {
    expect(gistSql("postgresql")).toContain('"rate" numeric(20, 10) NOT NULL');
    expect(gistSql("postgresql")).toContain(
      'CREATE UNIQUE INDEX "currencies_base_unique" ON "currencies" ("is_base") WHERE "is_base" = true'
    );
    expect(gistSql("sqlite")).toContain(
      'CREATE UNIQUE INDEX "currencies_base_unique" ON "currencies" ("is_base") WHERE "is_base" = 1'
    );
    expect(gistSql("mysql")).toContain("`rate` decimal(20, 10) NOT NULL");
    expect(gistSql("sqlite")).toContain('"rate" text NOT NULL');
    expect(gistSql("sqlite")).toContain('"inverse_rate" text NULL');
    expect(gistSql("sqlite")).not.toMatch(/\breal\b/i);
    expect(gistSql("mysql")).toContain("`updated_at` datetime(3) NOT NULL");
    // MySQL has no partial indexes: no base index, transactional guard.
    expect(gistSql("mysql")).not.toContain("base_unique");
    expect(gistSql("mysql")).not.toMatch(/text\s+PRIMARY KEY/i);
  });

  it("adapter fails fast on missing columns; plugin persistence is explicit", () => {
    const table = sqliteTable("nope", { code: text("code").primaryKey() });
    expect(() => createDrizzleCurrencyStore({ db: {}, table })).toThrow(
      /currency store: table is missing required column/
    );
    expect(() => createCurrencyPlugin({ scope: "global" } as any)).toThrow(
      /manager, or both store and rateStore, is required/
    );
  });
});

const harnesses: DialectHarness[] = [];
afterAll(async () => {
  for (const harness of harnesses) await harness.cleanup();
});

const usd = { code: "USD", name: "US Dollar", symbol: "$", decimals: 2, enabled: true, isBase: true };
const eur = { code: "EUR", name: "Euro", symbol: "€", decimals: 2, enabled: true, isBase: false };
const rate = {
  from: "EUR",
  to: "USD",
  rate: 0.1,
  source: "test",
  updatedAt: "2026-12-24T10:00:00.000Z",
};

for (const dialect of ["sqlite", "postgresql", "d1"] as const) {
  const gistDialect = dialect === "d1" ? "sqlite" : dialect;
  describe(`currency adapters — ${dialectLabel(dialect)}`, () => {
    it("executes the gist SQL, round-trips rates and single base", { timeout: 60_000 }, async (ctx) => {
      const harness = await setupDialect(dialect);
      if (!harness) {
        ctx.skip(`${dialectLabel(dialect)} driver not installed (scratch-only dependency)`);
        return;
      }
      harnesses.push(harness);
      await harness.execSql(gistSql(gistDialect));
      const store = createDrizzleCurrencyStore({
        db: harness.db,
        table: dialect === "postgresql" ? postgresCurrencies() : sqliteCurrencies(),
      });
      const rateStore = createDrizzleExchangeRateStore({
        db: harness.db,
        table: dialect === "postgresql" ? postgresRates() : sqliteRates(),
      });

      await store.upsert(usd as any);
      await store.upsert(eur as any);
      expect(await store.getBaseCurrency!()).toBe("USD");
      // Partial unique index: a second base cannot be inserted raw.
      await expect(
        harness.execSql(
          dialect === "postgresql"
            ? `INSERT INTO currencies (code, name, symbol, is_base) VALUES ('GBP', 'Pound', '£', true)`
            : `INSERT INTO currencies (code, name, symbol, is_base) VALUES ('GBP', 'Pound', '£', 1)`
        )
      ).rejects.toThrow();
      await store.setBaseCurrency!("EUR");
      expect(await store.getBaseCurrency!()).toBe("EUR");
      expect((await store.get("USD"))?.isBase).toBe(false);
      expect((await store.list()).filter((c) => c.isBase)).toHaveLength(1);

      await rateStore.upsert(rate);
      const rates = await rateStore.list();
      expect(rates).toHaveLength(1);
      expect(rates[0]?.rate).toBe("0.1");
      expect(rates[0]?.inverseRate).toBeCloseTo(10, 10);
      expect(rates[0]?.updatedAt).toBe(rate.updatedAt);
      // Upsert by composite PK updates in place.
      await rateStore.upsert({ ...rate, rate: 1.1 });
      expect((await rateStore.list())[0]?.rate).toBe("1.1");
      expect(await rateStore.delete("EUR", "USD")).toBe(true);
      expect(await rateStore.list()).toHaveLength(0);
    });
  });
}

describe("currency adapters — postgresql exact numeric storage (live)", () => {
  it("stores the rate as exact decimal text, not a float", { timeout: 60_000 }, async (ctx) => {
    const harness = await setupDialect("postgresql");
    if (!harness) {
      ctx.skip("postgresql via pglite (live) driver not installed (scratch-only dependency)");
      return;
    }
    harnesses.push(harness);
    await harness.execSql(gistSql("postgresql"));
    const rateStore = createDrizzleExchangeRateStore({
      db: harness.db,
      table: postgresRates(),
    });
    await rateStore.upsert({ ...rate, rate: 0.1, inverseRate: 10 });
    const raw = await harness.client.query(
      `SELECT rate::text AS rate_text FROM exchange_rates WHERE from_code = 'EUR'`
    );
    expect(raw.rows[0].rate_text).toBe("0.1000000000");
  });
});

describe("currency adapters — renamed columns via mapping (sqlite live)", () => {
  it("maps canonical fields onto an existing table's properties", async () => {
    const harness = await setupDialect("sqlite");
    harnesses.push(harness!);
    await harness!.execSql(`CREATE TABLE legacy_currencies (
      code TEXT PRIMARY KEY, name TEXT NOT NULL, symbol TEXT NOT NULL,
      decimals INTEGER NOT NULL DEFAULT 2, symbol_position TEXT,
      thousands_separator TEXT, decimal_separator TEXT,
      is_enabled INTEGER NOT NULL DEFAULT 1, base INTEGER
    )`);
    const { integer } = await import("drizzle-orm/sqlite-core");
    const table = sqliteTable("legacy_currencies", {
      code: text("code").primaryKey(),
      name: text("name").notNull(),
      symbol: text("symbol").notNull(),
      decimals: integer("decimals").notNull(),
      symbolPosition: text("symbol_position"),
      thousandsSeparator: text("thousands_separator"),
      decimalSeparator: text("decimal_separator"),
      isEnabled: integer("is_enabled").notNull(),
      base: integer("base"),
    });
    const store = createDrizzleCurrencyStore({
      db: harness!.db,
      table,
      columns: { enabled: "isEnabled", isBase: "base" },
    });
    await store.upsert(usd as any);
    await store.upsert(eur as any);
    expect(await store.getBaseCurrency!()).toBe("USD");
    await store.setBaseCurrency!("EUR");
    expect(await store.getBaseCurrency!()).toBe("EUR");
  });
});

describe("currency adapters — mysql (SIMULATED, SQL-generation only)", () => {
  it("upserts with ON DUPLICATE KEY UPDATE and decimal text params", async () => {
    const seen: Array<{ sql: string; params: unknown[]; method: string }> = [];
    const db = drizzleMysqlProxy(async (sqlText, params, method) => {
      seen.push({ sql: sqlText, params, method });
      if (method === "all" && sqlText.includes("exchange_rates")) {
        return { rows: [["EUR", "USD", "0.1000000000", "10.0000000000", "2026-12-24", "test", rate.updatedAt.replace("T", " ").replace("Z", "")]] };
      }
      if (method === "all") {
        return { rows: [["USD", "US Dollar", "$", 2, null, null, null, 1, 1]] };
      }
      return { rows: [{ insertId: 0, affectedRows: 1 }] };
    });
    const store = createDrizzleCurrencyStore({ db, table: mysqlCurrencies() });
    await store.upsert(usd as any);
    const currencyInsert = seen.find((s) => s.sql.startsWith("insert"))!;
    expect(currencyInsert.sql).toContain("`currencies`");
    expect(currencyInsert.sql).toContain("on duplicate key update");
    expect((await store.get("USD"))?.isBase).toBe(true);

    const rateStore = createDrizzleExchangeRateStore({ db, table: mysqlRates() });
    await rateStore.upsert(rate);
    const rateInsert = seen.filter((s) => s.sql.startsWith("insert"))[1]!;
    expect(rateInsert.sql).toContain("`exchange_rates`");
    expect(rateInsert.sql).toContain("on duplicate key update");
    // Exact decimal: rate crosses as decimal text, not a float param.
    expect(rateInsert.params).toContain("0.1");
    const rates = await rateStore.list();
    expect(rates[0]?.rate).toBe("0.1");
    expect(rates[0]?.updatedAt).toBe(rate.updatedAt);
  });
});
