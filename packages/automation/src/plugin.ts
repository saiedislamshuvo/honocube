/**
 * createAutomationPlugin — low-code workflow automation (RFC 0003 Phase 3.5).
 *
 * Mounts `/automations*` admin routes and processes events from the app's
 * event bus. Action side-effects go through ports (`recordCreator`, `fetchFn`)
 * — the engine never pretends to act (RFC 0003 Phase 1.7).
 */

import type { Plugin, PluginContext, AutomationRule, AutomationEngine, AutomationEngineOptions } from "@honocube/contracts";
import { guardPluginApp, OutboundUrlError } from "@honocube/contracts";
import {
  createAutomationEngine,
  type AutomationEngineExOptions,
} from "./engine.js";
import {
  createMemoryAutomationRuleStore,
  createMemoryAutomationRunStore,
  type AutomationRuleStore,
  type AutomationRunStore,
} from "./store.js";

export interface AutomationPluginOptions extends AutomationEngineExOptions {
  ruleStore?: AutomationRuleStore;
  runStore?: AutomationRunStore;
  /** Notification engine facade used by the default send_notification action. */
  notificationEngine?: AutomationEngineOptions["notificationEngine"];
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
  /** Explicitly serve admin routes without authorization. Default: false (fail-closed). */
  public?: boolean;
}

/** Tenant scope comes from resolved request context only — never query/body. */
const resolvedTenantId = (c: any): string | undefined => {
  const appContext = c.get?.("appContext") || {};
  const value =
    c.get?.("tenantId") ?? appContext.tenantId ?? appContext.tenant?.id ?? appContext.user?.tenantId;
  return value != null ? String(value) : undefined;
};

export function createAutomationPlugin(options: AutomationPluginOptions = {}): Plugin {
  let engine: AutomationEngine | undefined;

  const authorization = { authorize: options.authorize, public: options.public, message: "Unauthorized to manage automations." };

  return {
    name: "automation",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/automations" }], events: true },
    permissions: ["automation:manage"],
    authorization,

    register(ctx: PluginContext) {
      // The engine subscribes to ctx.eventBus itself — one dispatch path.
      engine = createAutomationEngine({
        ...options,
        eventBus: ctx.eventBus,
        ruleStore: options.ruleStore ?? createMemoryAutomationRuleStore(options.initialRules ?? []),
        runStore: options.runStore ?? createMemoryAutomationRunStore(options.maxLogsLimit),
      });
      (ctx.app as any).automationEngine = engine;

      const api = guardPluginApp(ctx.app, authorization, "automation");

      api.get("/automations", async (c: any) => {
        const rules = await engine!.getRules(c.req.query("resource"));
        return c.json({ data: rules });
      });

      api.post("/automations", async (c: any) => {
        const body = await c.req.json();
        try {
          const rule = await engine!.addRule({ enabled: true, ...body, tenantId: resolvedTenantId(c) } as AutomationRule);
          return c.json({ data: rule }, 201);
        } catch (error: any) {
          if (error instanceof OutboundUrlError) {
            return c.json({ error: error.message, code: error.code, reason: error.reason }, 400);
          }
          throw error;
        }
      });

      api.get("/automations/logs", async (c: any) => {
        return c.json({ data: await engine!.getExecutionLogs() });
      });

      api.get("/automations/:id", async (c: any) => {
        const rule = await engine!.getRule(c.req.param("id"));
        if (!rule) return c.json({ error: "Automation rule not found" }, 404);
        return c.json({ data: rule });
      });

      api.put("/automations/:id", async (c: any) => {
        try {
          const updated = await engine!.updateRule(c.req.param("id"), { ...(await c.req.json()), tenantId: resolvedTenantId(c) });
          if (!updated) return c.json({ error: "Automation rule not found" }, 404);
          return c.json({ data: updated });
        } catch (error: any) {
          if (error instanceof OutboundUrlError) {
            return c.json({ error: error.message, code: error.code, reason: error.reason }, 400);
          }
          throw error;
        }
      });

      api.delete("/automations/:id", async (c: any) => {
        return c.json({ success: await engine!.removeRule(c.req.param("id")) });
      });

      api.post("/automations/test", async (c: any) => {
        const body = await c.req.json();
        const rule = body.rule;
        if (!rule) return c.json({ error: "rule definition required" }, 400);
        return c.json(engine!.testRule(rule, body.mockPayload || body.mockEvent || {}));
      });
    },
  };
}

export { createAutomationEngine } from "./engine.js";
export type { AutomationEngineExOptions } from "./engine.js";
export type { AutomationRuleStore, AutomationRunStore };
export {
  createMemoryAutomationRuleStore,
  createMemoryAutomationRunStore,
} from "./store.js";
