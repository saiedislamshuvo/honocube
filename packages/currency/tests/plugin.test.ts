import { describe, it, expect, vi } from "vitest";
import { createApp } from "@honocube/api";
import {
  createCurrencyPlugin,
  createCurrencyManager,
  DEFAULT_EXCHANGE_RATES,
  formatMoney,
} from "../src/index.js";

describe("createCurrencyPlugin — manager, rates, routes (Issue #250)", () => {
  it("ships no built-in rates and fails honestly without a path (1.8)", () => {
    expect(DEFAULT_EXCHANGE_RATES).toEqual([]);
    const manager = createCurrencyManager();
    expect(manager.listRates()).toEqual([]);
    expect(() => manager.convert(100, "EUR", "USD")).toThrow("Exchange rate path not found");
  });

  it("converts and formats with explicit rates", () => {
    const manager = createCurrencyManager({
      exchangeRates: [
        { from: "EUR", to: "USD", rate: 1.1, updatedAt: new Date().toISOString() },
      ],
    });
    expect(manager.convert(100, "EUR", "USD").convertedAmount).toBeCloseTo(110, 5);
    expect(formatMoney(1250.5, "USD")).toBe("$1,250.50");
  });

  it("refreshRates fetches through the FxRatePort and refuses without one", async () => {
    const rateProvider = vi.fn(async (base: string) => [
      { from: "EUR", to: base, rate: 1.2, updatedAt: new Date().toISOString() },
    ]);
    const manager = createCurrencyManager({ rateProvider });
    await manager.refreshRates();
    expect(rateProvider).toHaveBeenCalledWith("USD");
    expect(manager.convert(10, "EUR", "USD").convertedAmount).toBeCloseTo(12, 5);

    const bare = createCurrencyManager();
    await expect(bare.refreshRates()).rejects.toThrow("No rate provider configured");
  });

  it("serves the /currencies admin routes and guards them", async () => {
    const app = createApp({
      adapter: {} as any,
      plugins: [
        createCurrencyPlugin({ public: true, scope: "global",
          manager: createCurrencyManager({ exchangeRates: [{ from: "EUR", to: "USD", rate: 1.1, updatedAt: new Date().toISOString() }] }),
          authorize: async () => true,
        }),
      ],
    });
    const api = app.defineApi({});

    const list = await api.request("/currencies");
    expect(list.status).toBe(200);
    expect(((await list.json()) as any).data.length).toBeGreaterThan(0);

    const convert = await api.request("/currencies/convert", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ amount: 10, from: "EUR", to: "USD" }),
    });
    expect(((await convert.json()) as any).data.convertedAmount).toBeCloseTo(11, 5);

    const setRate = await api.request("/currencies/rates", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ from: "GBP", to: "USD", rate: 1.25 }),
    });
    expect(setRate.status).toBe(201);

    const denyApp = createApp({
      adapter: {} as any,
      plugins: [createCurrencyPlugin({ public: true, scope: "global", authorize: async () => false, manager: createCurrencyManager() })],
    });
    expect((await denyApp.defineApi({}).request("/currencies")).status).toBe(403);
  });

  it("registers nothing when no plugin is passed (Tier-1 boots clean)", async () => {
    const app = createApp({ adapter: {} as any });
    expect((await app.defineApi({}).request("/currencies")).status).toBe(404);
  });
});
