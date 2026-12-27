import { describe, expect, it } from "vitest";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createPersistentCurrencyManager } from "../src/manager.js";
import { createDrizzleCurrencyStore, createDrizzleExchangeRateStore } from "../src/drizzle.js";
import { declareCurrencyTable, declareExchangeRateTable } from "../src/schema/sqlite.js";

describe("Persistent currency catalog (issue #359)", () => {
  it("hydrates definitions/base/rates and preserves direct rate direction on delete", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    await client.execute(`CREATE TABLE currencies (code TEXT PRIMARY KEY, name TEXT NOT NULL, symbol TEXT NOT NULL, decimals INTEGER NOT NULL DEFAULT 2, symbol_position TEXT, thousands_separator TEXT, decimal_separator TEXT, enabled INTEGER NOT NULL DEFAULT true, is_base INTEGER)`);
    await client.execute(`CREATE TABLE exchange_rates (from_code TEXT NOT NULL, to_code TEXT NOT NULL, rate REAL NOT NULL, inverse_rate REAL, effective_date TEXT NOT NULL, source TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (from_code, to_code, effective_date))`);
    const manager = await createPersistentCurrencyManager({
      store: createDrizzleCurrencyStore({ db, table: declareCurrencyTable() }),
      rateStore: createDrizzleExchangeRateStore({ db, table: declareExchangeRateTable() }),
      currencies: [
        { code: "USD", name: "US Dollar", symbol: "$", decimals: 2, enabled: true, isBase: true },
        { code: "EUR", name: "Euro", symbol: "€", decimals: 2, enabled: true },
      ],
    });
    await manager.setRate("EUR", "USD", 1.1);
    await manager.setRate("USD", "EUR", 0.9);
    expect(manager.convert(100, "EUR", "USD").convertedAmount).toBeCloseTo(110, 5);
    expect(await manager.deleteRate("EUR", "USD")).toBe(true);
    expect(manager.listRates()).toHaveLength(1);
    expect(manager.listRates()[0].from).toBe("USD");
    const restored = await createPersistentCurrencyManager({
      store: createDrizzleCurrencyStore({ db, table: declareCurrencyTable() }),
      rateStore: createDrizzleExchangeRateStore({ db, table: declareExchangeRateTable() }),
    });
    expect(restored.getBaseCurrency()).toBe("USD");
    expect(restored.listRates()).toHaveLength(1);
    await restored.setBaseCurrency("EUR");
    expect(restored.getBaseCurrency()).toBe("EUR");
    expect(restored.listCurrencies().find((c) => c.isBase)?.code).toBe("EUR");
  });
});
