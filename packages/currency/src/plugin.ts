/**
 * createCurrencyPlugin — multi-currency catalog and FX conversion
 * (RFC 0003 Phase 3.8).
 *
 * Mounts `/currencies*` admin routes over the currency manager. Rates are
 * real data: supply `exchangeRates`, `setRate`, or a `rateProvider` +
 * `refreshRates()` — honocube ships none (RFC 0003 Phase 1.8).
 */

import type { Plugin, PluginContext, PluginAuthorizeContext, PluginTenancyOptions, RuntimeKind, RuntimeStateConfig } from "@honocube/contracts";
import { guardPluginApp, assertStoreChoice, requireTenant } from "@honocube/contracts";
import type { CurrencyManager } from "@honocube/contracts";
import { createCurrencyManager } from "./base-manager.js";
import { createPersistentCurrencyManager } from "./manager.js";
import type { PersistentCurrencyManager, PersistentCurrencyManagerConfig } from "./types.js";

export interface CurrencyPluginOptions extends PersistentCurrencyManagerConfig {
  /**
   * Persistence — `manager`, or both `store` and `rateStore`, is
   * required; there is no implicit in-memory default (table-ports
   * pattern, audit precedent). Pass the Drizzle stores from
   * `@honocube/currency/drizzle` (seed config in `currencies` /
   * `exchangeRates` fills missing rows), your own ports, or
   * `createCurrencyManager()` as an explicit in-memory dev/test
   * choice via `manager`.
   */
  manager?: CurrencyManager | PersistentCurrencyManager;
  /**
   * Guards every /currencies route. Currency data is global (below), so
   * this must be a platform-admin check for `write` actions — use the
   * third argument's action (`read` for list/rates/convert, `write`
   * for add/base/rate/delete) to let tenant users read but not mutate.
   */
  authorize?: (c: any, appContext: any, context: PluginAuthorizeContext) => boolean | Promise<boolean>;
  /** Explicitly serve admin routes without authorization. Default: false (fail-closed). */
  public?: boolean;
  /**
   * Required explicit acknowledgement that currencies/rates/base are
   * GLOBAL platform data shared by every tenant (C4) — there is no
   * per-tenant currency scope and no platform-admin concept in the
   * kernel, so the operator must opt in here and gate writes with a
   * platform-admin `authorize`. Omitting it throws at startup instead
   * of silently mounting global mutation behind a tenant-level gate.
   */
  scope: "global";
  /**
   * Tenancy shape for resolving the company base currency from
   * tenant settings (`settings` option) on the snapshot route.
   * Rates/currencies stay global either way. Default multi: the
   * snapshot route fails closed without a resolved tenant when
   * settings are wired and no explicit baseCurrency is given.
   * Single-tenant apps pass `{ mode: "single" }`.
   */
  tenancy?: PluginTenancyOptions;
  /** Declared deployment shape (P0.6); app-level runtime via PluginContext takes precedence. */
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
}

export function createCurrencyPlugin(options: CurrencyPluginOptions): Plugin {
  if (options?.scope !== "global") {
    throw new Error(
      'createCurrencyPlugin requires scope: "global" — currencies, rates and the base ' +
        "currency are platform-global data shared by all tenants (C4). Gate write " +
        "actions with a platform-admin authorize hook."
    );
  }
  if (!options.manager && !(options.store && options.rateStore)) {
    throw new Error(
      `createCurrencyPlugin: manager, or both store and rateStore, is ` +
        `required — there is no implicit in-memory default. Pass the ` +
        `Drizzle stores from "@honocube/currency/drizzle", your own ` +
        `ports, or createCurrencyManager() as an explicit in-memory ` +
        `dev/test choice.`
    );
  }
  const { manager: provided, authorize, public: publicAccess, scope: _scope, tenancy, runtime, state, ...config } = options;
  // Placeholder until ensureManager() hydrates the persistent manager
  // from the provided stores on first route use.
  let manager: CurrencyManager | PersistentCurrencyManager = provided ??
    createCurrencyManager(config);
  // Fail-fast defaults (P0.6): a provided memory manager is explicit:
  // allowed with a warning under workers/node-multi. Provided stores
  // are the persistent path and need no assertion.
  const assertManager = (rt?: RuntimeKind, st?: RuntimeStateConfig) => {
    if (provided) {
      assertStoreChoice({ concern: "currency.manager", store: provided, runtime: rt, state: st });
    }
  };
  if (runtime !== undefined || state !== undefined) assertManager(runtime, state);
  let persistentManager: Promise<PersistentCurrencyManager> | undefined = provided
    ? Promise.resolve(provided as PersistentCurrencyManager)
    : undefined;
  const ensureManager = async () => {
    if (!persistentManager && (config.store || config.rateStore)) {
      persistentManager = createPersistentCurrencyManager(config);
    }
    if (persistentManager) manager = await persistentManager;
    return manager;
  };

  const authorization = { authorize, public: publicAccess, message: "Unauthorized to manage currencies." };

  return {
    name: "currency",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/currencies" }] },
    permissions: ["currency:manage"],
    authorization,

    register(ctx: PluginContext) {
      assertManager(ctx.runtime ?? runtime, ctx.state ?? state);
      const api = guardPluginApp(ctx.app, authorization, "currency");
      (api as any).currencyManager = manager;


      api.get("/currencies", async (c: any) => {
        await ensureManager();
        const enabledOnly = c.req.query("enabled") === "true";
        const list = manager.listCurrencies(enabledOnly ? { enabled: true } : undefined);
        return c.json({ baseCurrency: manager.getBaseCurrency(), data: list, total: list.length });
      });

      api.post("/currencies", async (c: any) => {
        await ensureManager();
        const body = await c.req.json().catch(() => ({}));
        if (!body.code) return c.json({ error: "Currency code is required." }, 400);
        try {
          return c.json({ data: await manager.addCurrency(body) }, 201);
        } catch (err: any) {
          return c.json({ error: err?.message || "Failed to add currency." }, 400);
        }
      });

      api.put("/currencies/base", async (c: any) => {
        await ensureManager();
        const body = await c.req.json().catch(() => ({}));
        try {
          const base = await manager.setBaseCurrency(body.code);
          return c.json({ data: { baseCurrency: base } });
        } catch (err: any) {
          return c.json({ error: err?.message || "Failed to set base currency." }, 400);
        }
      });

      api.get("/currencies/rates", async (c: any) => {
        await ensureManager();
        // ?date=YYYY-MM-DD returns the effective set on that date
        // (latest on/before per pair); absent = every dated row.
        try {
          const data = manager.listRates(c.req.query("date") || undefined);
          return c.json({ data, total: data.length });
        } catch (err: any) {
          return c.json({ error: err?.message || "Invalid date." }, 400);
        }
      });

      api.post("/currencies/rates", async (c: any) => {
        await ensureManager();
        const body = await c.req.json().catch(() => ({}));
        if (!body.from || !body.to || body.rate === undefined) {
          return c.json({ error: "from, to and rate are required." }, 400);
        }
        try {
          return c.json({ data: await manager.setRate(body.from, body.to, Number(body.rate), body.source, { effectiveDate: body.effectiveDate }) }, 201);
        } catch (err: any) {
          return c.json({ error: err?.message || "Failed to set rate." }, 400);
        }
      });

      api.post("/currencies/convert", async (c: any) => {
        await ensureManager();
        const body = await c.req.json().catch(() => ({}));
        try {
          return c.json({ data: manager.convert(Number(body.amount ?? 0), body.from, body.to, { date: body.date, baseCurrency: body.baseCurrency }) });
        } catch (err: any) {
          return c.json({ error: err?.message || "Conversion failed." }, 400);
        }
      });

      api.post("/currencies/snapshot", async (c: any) => {
        await ensureManager();
        const body = await c.req.json().catch(() => ({}));
        if (!body.currency) {
          return c.json({ error: "currency is required." }, 400);
        }
        // Company base currency: explicit body > tenant setting >
        // manager base. Tenant comes from request context only.
        let scope;
        if (!body.baseCurrency && config.settings) {
          const tenant = requireTenant(c, tenancy);
          if (!tenant.ok) return tenant.response;
          scope = tenant.scope;
        }
        try {
          return c.json({
            data: await manager.snapshot(Number(body.amount ?? 0), body.currency, {
              date: body.date,
              baseCurrency: body.baseCurrency,
              scope,
            }),
          });
        } catch (err: any) {
          return c.json({ error: err?.message || "Snapshot failed." }, 400);
        }
      });

      api.delete("/currencies/:code", async (c: any) => {
        await ensureManager();
        try {
          return c.json({ success: await manager.removeCurrency(c.req.param("code")) });
        } catch (err: any) {
          return c.json({ error: err?.message || "Failed to remove currency." }, 400);
        }
      });
    },
  };
}
