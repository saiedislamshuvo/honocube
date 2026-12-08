/**
 * createAutomationFeature — low-code workflow automation (RFC 0003 Phase 3.5).
 *
 * Mounts `/automations*` admin routes and processes events from the app's
 * event bus. Action side-effects go through ports (`recordCreator`, `fetchFn`)
 * — the engine never pretends to act (RFC 0003 Phase 1.7).
 */

import type { Feature, FeatureContext, AutomationRule, AutomationEngine, AutomationEngineOptions } from "@honocube/contracts";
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

export interface AutomationFeatureOptions extends AutomationEngineExOptions {
  ruleStore?: AutomationRuleStore;
  runStore?: AutomationRunStore;
  /** Notification engine facade used by the default send_notification action. */
  notificationEngine?: AutomationEngineOptions["notificationEngine"];
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
}

export function createAutomationFeature(options: AutomationFeatureOptions = {}): Feature {
  let engine: AutomationEngine | undefined;

  return {
    name: "automation",

    register(ctx: FeatureContext) {
      // The engine subscribes to ctx.eventBus itself — one dispatch path.
      engine = createAutomationEngine({
        ...options,
        eventBus: ctx.eventBus,
        ruleStore: options.ruleStore ?? createMemoryAutomationRuleStore(options.initialRules ?? []),
        runStore: options.runStore ?? createMemoryAutomationRunStore(options.maxLogsLimit),
      });
      (ctx.app as any).automationEngine = engine;

      const api = ctx.app;
      const guard = async (c: any): Promise<Response | null> => {
        if (!options.authorize) return null;
        const appContext = c.get?.("appContext") || {};
        const ok = await options.authorize(c, appContext);
        return ok ? null : c.json({ error: "Unauthorized to manage automations." }, 403);
      };

      api.get("/automations", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const rules = await engine!.getRules(c.req.query("resource"));
        return c.json({ data: rules });
      });

      api.post("/automations", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const body = await c.req.json();
        const rule = await engine!.addRule({ enabled: true, ...body } as AutomationRule);
        return c.json({ data: rule }, 201);
      });

      api.get("/automations/logs", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        return c.json({ data: await engine!.getExecutionLogs() });
      });

      api.get("/automations/:id", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const rule = await engine!.getRule(c.req.param("id"));
        if (!rule) return c.json({ error: "Automation rule not found" }, 404);
        return c.json({ data: rule });
      });

      api.put("/automations/:id", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const updated = await engine!.updateRule(c.req.param("id"), await c.req.json());
        if (!updated) return c.json({ error: "Automation rule not found" }, 404);
        return c.json({ data: updated });
      });

      api.delete("/automations/:id", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        return c.json({ success: await engine!.removeRule(c.req.param("id")) });
      });

      api.post("/automations/test", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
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
