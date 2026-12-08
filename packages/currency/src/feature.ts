/**
 * createCurrencyFeature — multi-currency catalog and FX conversion
 * (RFC 0003 Phase 3.8).
 *
 * Mounts `/currencies*` admin routes over the currency manager. Rates are
 * real data: supply `exchangeRates`, `setRate`, or a `rateProvider` +
 * `refreshRates()` — honocube ships none (RFC 0003 Phase 1.8).
 */

import type { Feature, FeatureContext } from "@honocube/contracts";
import type { CurrencyManager } from "@honocube/contracts";
import { createCurrencyManager } from "./base-manager.js";
import { createPersistentCurrencyManager } from "./manager.js";
import type { PersistentCurrencyManager, PersistentCurrencyManagerConfig } from "./types.js";

export interface CurrencyFeatureOptions extends PersistentCurrencyManagerConfig {
  manager?: CurrencyManager | PersistentCurrencyManager;
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
}

export function createCurrencyFeature(options: CurrencyFeatureOptions = {}): Feature {
  const { manager: provided, authorize, ...config } = options;
  let manager: CurrencyManager | PersistentCurrencyManager = provided ?? createCurrencyManager(config);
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

  return {
    name: "currency",

    register(ctx: FeatureContext) {
      const api = ctx.app;
      (api as any).currencyManager = manager;

      const guard = async (c: any): Promise<Response | null> => {
        await ensureManager();
        if (!authorize) return null;
        const appContext = c.get?.("appContext") || {};
        const ok = await authorize(c, appContext);
        return ok ? null : c.json({ error: "Unauthorized to manage currencies." }, 403);
      };

      api.get("/currencies", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const enabledOnly = c.req.query("enabled") === "true";
        const list = manager.listCurrencies(enabledOnly ? { enabled: true } : undefined);
        return c.json({ baseCurrency: manager.getBaseCurrency(), data: list, total: list.length });
      });

      api.post("/currencies", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const body = await c.req.json().catch(() => ({}));
        if (!body.code) return c.json({ error: "Currency code is required." }, 400);
        try {
          return c.json({ data: await manager.addCurrency(body) }, 201);
        } catch (err: any) {
          return c.json({ error: err?.message || "Failed to add currency." }, 400);
        }
      });

      api.put("/currencies/base", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const body = await c.req.json().catch(() => ({}));
        try {
          const base = await manager.setBaseCurrency(body.code);
          return c.json({ data: { baseCurrency: base } });
        } catch (err: any) {
          return c.json({ error: err?.message || "Failed to set base currency." }, 400);
        }
      });

      api.get("/currencies/rates", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        return c.json({ data: manager.listRates(), total: manager.listRates().length });
      });

      api.post("/currencies/rates", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const body = await c.req.json().catch(() => ({}));
        if (!body.from || !body.to || body.rate === undefined) {
          return c.json({ error: "from, to and rate are required." }, 400);
        }
        try {
          return c.json({ data: await manager.setRate(body.from, body.to, Number(body.rate), body.source) }, 201);
        } catch (err: any) {
          return c.json({ error: err?.message || "Failed to set rate." }, 400);
        }
      });

      api.post("/currencies/convert", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const body = await c.req.json().catch(() => ({}));
        try {
          return c.json({ data: manager.convert(Number(body.amount ?? 0), body.from, body.to) });
        } catch (err: any) {
          return c.json({ error: err?.message || "Conversion failed." }, 400);
        }
      });

      api.delete("/currencies/:code", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        try {
          return c.json({ success: await manager.removeCurrency(c.req.param("code")) });
        } catch (err: any) {
          return c.json({ error: err?.message || "Failed to remove currency." }, 400);
        }
      });
    },
  };
}
