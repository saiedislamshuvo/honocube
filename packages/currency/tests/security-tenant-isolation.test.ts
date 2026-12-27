import { describe, it, expect } from "vitest";
import { createApp } from "@honocube/api";
import { createCurrencyPlugin } from "../src/plugin.js";
import { createCurrencyManager } from "../src/base-manager.js";

/**
 * C4 for currency: data is platform-global, so there is no tenant
 * scoping to apply — instead mounting requires explicit
 * `scope: "global"` opt-in and writes are separable via the authorize
 * action so a tenant admin can read/convert but not mutate global
 * rates/base for every tenant.
 */
describe("C4 currency global scope", () => {
  it("refuses to mount without explicit scope:\"global\" opt-in", () => {
    expect(() => createCurrencyPlugin({ public: true } as any)).toThrow(/scope: "global"/);
    expect(() => createCurrencyPlugin({} as any)).toThrow(/scope: "global"/);
    expect(() =>
      createCurrencyPlugin({ public: true, scope: "tenant" } as any)
    ).toThrow(/scope: "global"/);
  });

  it("tenant-level authorize can read/convert but not write global data", async () => {
    const app = createApp({
      adapter: {} as any,
      getContext: (c: any) => ({
        tenantId: c.req.header("x-tenant") || undefined,
        platformAdmin: c.req.header("x-platform-admin") === "true",
      }),
      plugins: [
        createCurrencyPlugin({
          scope: "global",
          manager: createCurrencyManager({
            exchangeRates: [
              { from: "EUR", to: "USD", rate: 1.1, updatedAt: new Date().toISOString() },
            ],
          }),
          // Recommended pattern: reads for tenant users, writes only
          // for platform admins (no kernel platform-admin concept).
          authorize: async (_c: any, appContext: any, { action }: any) =>
            action === "read" || appContext.platformAdmin === true,
        }),
      ],
    } as any);
    const api = app.defineApi({});
    const tenant = { headers: { "content-type": "application/json", "x-tenant": "tenant-a" } };
    const admin = {
      headers: { "content-type": "application/json", "x-platform-admin": "true" },
    };

    expect((await api.request("/currencies", tenant)).status).toBe(200);
    expect((await api.request("/currencies/rates", tenant)).status).toBe(200);
    expect(
      (await api.request("/currencies/convert", {
        method: "POST",
        ...tenant,
        body: JSON.stringify({ amount: 10, from: "EUR", to: "USD" }),
      })).status
    ).toBe(200);

    // Global mutations are denied for the tenant admin...
    for (const [path, init] of [
      ["/currencies", { method: "POST", body: JSON.stringify({ code: "XXX", name: "X", symbol: "X" }) }],
      ["/currencies/base", { method: "PUT", body: JSON.stringify({ code: "EUR" }) }],
      ["/currencies/rates", { method: "POST", body: JSON.stringify({ from: "EUR", to: "USD", rate: 99 }) }],
      ["/currencies/EUR", { method: "DELETE" }],
    ] as const) {
      const res = await api.request(path, { ...init, headers: tenant.headers } as any);
      expect(res.status, path).toBe(403);
    }
    // ...and the rate is unchanged.
    const rates = await (await api.request("/currencies/rates", tenant)).json() as any;
    expect(rates.data.find((r: any) => r.from === "EUR" && r.to === "USD")?.rate).toBe("1.1");

    // Platform admin can write.
    expect(
      (await api.request("/currencies/rates", {
        method: "POST",
        ...admin,
        body: JSON.stringify({ from: "EUR", to: "USD", rate: 1.2 }),
      })).status
    ).toBe(201);
  });
});
