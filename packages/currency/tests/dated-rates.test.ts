import { describe, it, expect, vi } from "vitest";
import { tenantScope, type SettingsService } from "@honocube/contracts";
import { createApp } from "@honocube/api";
import {
  createCurrencyManager,
  createCurrencyPlugin,
  createCurrencyRateRefreshJob,
  currencyRateRefreshKey,
  snapshotMoney,
} from "../src/index.js";

/** Minimal settings service double over a per-tenant map. */
function fakeSettings(): SettingsService & {
  setFor(tenant: string, key: string, value: string): void;
} {
  const rows = new Map<string, string>();
  const bucket = (scope: any) =>
    typeof scope === "object" ? scope.tenantId : String(scope ?? "");
  return {
    setFor(tenant, key, value) {
      rows.set(`${tenant}:${key}`, value);
    },
    async get(key, scope) {
      return rows.get(`${bucket(scope)}:${key}`);
    },
    async set(key, value, scope) {
      rows.set(`${bucket(scope)}:${key}`, String(value));
      return { key, value, updatedAt: new Date().toISOString() };
    },
    async delete(key, scope) {
      return rows.delete(`${bucket(scope)}:${key}`);
    },
    async list() {
      return {};
    },
  };
}

describe("dated exchange rates + transaction snapshot (Frappe shape)", () => {
  it("lookup uses latest rate on/before the date; future rates never leak back", async () => {
    const manager = createCurrencyManager({ baseCurrency: "BDT" });
    await manager.setRate("USD", "BDT", 110, "Manual", { effectiveDate: "2026-01-01" });
    await manager.setRate("USD", "BDT", 120, "Manual", { effectiveDate: "2026-06-01" });

    expect(manager.getRate("USD", "BDT", { date: "2026-03-15" })).toBe("110");
    expect(manager.getRate("USD", "BDT", { date: "2026-06-01" })).toBe("120");
    expect(manager.getRate("USD", "BDT", { date: "2025-12-31" })).toBeUndefined();
    // Inverse + effective set per date.
    expect(manager.getRate("BDT", "USD", { date: "2026-03-15" })).toBe("0.0090909091");
    expect(manager.listRates("2026-03-15")).toHaveLength(1);
    expect(manager.listRates()).toHaveLength(2);
    // Setting a newer rate never rewrites the older dated row.
    const march = manager.convert(10, "USD", "BDT", { date: "2026-03-15" });
    expect(march.convertedAmount).toBe("1100");
    expect(march.rateDate).toBe("2026-01-01");
    expect(march.rateSource).toBe("Manual");
  });

  it("snapshot returns the fields stored on the transaction", async () => {
    const manager = createCurrencyManager({ baseCurrency: "BDT" });
    await manager.setRate("USD", "BDT", 110, "Bangladesh Bank", {
      effectiveDate: "2026-01-01",
    });
    const snap = await manager.snapshot(50, "USD", { date: "2026-02-01" });
    expect(snap).toEqual({
      amount: "50",
      currency: "USD",
      baseCurrency: "BDT",
      baseAmount: "5500",
      exchangeRate: "110",
      rateDate: "2026-01-01",
      rateSource: "Bangladesh Bank",
    });
    // Same-currency snapshot is rate 1, no rate row needed.
    const same = await manager.snapshot(500, "BDT", { date: "2026-02-01" });
    expect(same.exchangeRate).toBe("1");
    expect(same.baseAmount).toBe("500");
    // Pure helper agrees.
    expect(
      snapshotMoney({
        amount: 50,
        currency: "USD",
        baseCurrency: "BDT",
        rates: manager.listRates(),
        date: "2026-02-01",
      })
    ).toEqual(snap);
  });

  it("company base currency comes from tenant settings when wired", async () => {
    const settings = fakeSettings();
    settings.setFor("dhaka-co", "baseCurrency", "BDT");
    const manager = createCurrencyManager({ baseCurrency: "USD", settings });
    await manager.setRate("EUR", "BDT", 130, "Manual", { effectiveDate: "2026-01-01" });
    await manager.setRate("EUR", "USD", 1.1, "Manual", { effectiveDate: "2026-01-01" });

    expect(await manager.baseCurrencyFor(tenantScope("dhaka-co"))).toBe("BDT");
    // Tenant without the setting keeps the manager base (small-app path).
    expect(await manager.baseCurrencyFor(tenantScope("other-co"))).toBe("USD");

    const snap = await manager.snapshot(10, "EUR", {
      date: "2026-02-01",
      scope: tenantScope("dhaka-co"),
    });
    expect(snap.baseCurrency).toBe("BDT");
    expect(snap.baseAmount).toBe("1300");
  });

  it("provider refresh is dated and idempotent; job is a system job", async () => {
    const rateProvider = vi.fn(async () => [
      { from: "USD", to: "BDT", rate: 121, source: "provider-x", updatedAt: new Date().toISOString() },
    ]);
    const manager = createCurrencyManager({ baseCurrency: "BDT", rateProvider });
    const job = createCurrencyRateRefreshJob({ manager });
    expect(job.name).toBe("currency.refresh-rates");
    expect(job.tenant).toBe("none");
    expect(currencyRateRefreshKey("2026-06-01")).toBe(
      "currency.refresh-rates:2026-06-01"
    );

    const ctx = { jobId: "1", name: job.name, attempt: 1, maxAttempts: 3, context: {}, enqueuedAt: new Date().toISOString() };
    await job.handler!({ date: "2026-06-01" }, ctx as any);
    await job.handler!({ date: "2026-06-01" }, ctx as any); // redelivery
    expect(manager.listRates()).toHaveLength(1);
    expect(manager.listRates()[0]?.effectiveDate).toBe("2026-06-01");
    expect(manager.listRates()[0]?.source).toBe("provider-x");
  });

  it("plugin snapshot route resolves tenant base from settings, fail-closed", async () => {
    const settings = fakeSettings();
    settings.setFor("tenant-a", "baseCurrency", "BDT");
    const manager = createCurrencyManager({ baseCurrency: "USD", settings });
    await manager.setRate("USD", "BDT", 120, "Manual", { effectiveDate: "2026-01-01" });
    const app = createApp({
      adapter: {} as any,
      getContext: (c: any) => ({ tenantId: c.req.header("x-tenant") || undefined }),
      plugins: [
        createCurrencyPlugin({
          scope: "global",
          manager,
          settings,
          authorize: async () => true,
        }),
      ],
    } as any);
    const api = app.defineApi({});
    const post = (tenant?: string) =>
      api.request("/currencies/snapshot", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(tenant ? { "x-tenant": tenant } : {}),
        },
        body: JSON.stringify({ amount: 10, currency: "USD", date: "2026-02-01" }),
      });

    const own = (await (await post("tenant-a")).json()) as any;
    expect(own.data.baseCurrency).toBe("BDT");
    expect(own.data.baseAmount).toBe("1200");
    expect(own.data.rateDate).toBe("2026-01-01");
    // Settings wired + no resolved tenant = 403, never global fallback.
    expect((await post()).status).toBe(403);

    // Dated rate write + effective-date read over routes.
    const setRate = await api.request("/currencies/rates", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tenant": "tenant-a" },
      body: JSON.stringify({
        from: "USD",
        to: "BDT",
        rate: 125,
        source: "Manual",
        effectiveDate: "2026-06-01",
      }),
    });
    expect(setRate.status).toBe(201);
    const march = (await (
      await api.request("/currencies/rates?date=2026-03-01", {
        headers: { "x-tenant": "tenant-a" },
      })
    ).json()) as any;
    expect(march.data).toHaveLength(1);
    expect(march.data[0].rate).toBe("120");
  });
});
