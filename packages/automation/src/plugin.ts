/**
 * createAutomationPlugin — low-code workflow automation (RFC 0003 Phase 3.5).
 *
 * Mounts `/automations*` admin routes and processes events from the app's
 * event bus. Action side-effects go through ports (`recordCreator`, `fetchFn`)
 * — the engine never pretends to act (RFC 0003 Phase 1.7).
 */

import type { Plugin, PluginContext, AutomationRule, AutomationEngine, AutomationEngineOptions, PluginAuthorizeContext } from "@honocube/contracts";
import {
  guardPluginApp,
  OutboundUrlError,
  requireTenant,
  isPluginTenantConflictError,
  singleTenantScope,
  assertStoreChoice,
} from "@honocube/contracts";
import {
  createAutomationEngine,
  type AutomationEngineExOptions,
} from "./engine.js";
import type {
  AutomationRuleStore,
  AutomationRunStore,
} from "./store.js";

export interface AutomationPluginOptions extends AutomationEngineExOptions {
  /** Required — see AutomationEngineExOptions (no implicit memory). */
  ruleStore: AutomationRuleStore;
  runStore: AutomationRunStore;
  /** Notification engine facade used by the default send_notification action. */
  notificationEngine?: AutomationEngineOptions["notificationEngine"];
  authorize?: (c: any, appContext: any, context: PluginAuthorizeContext) => boolean | Promise<boolean>;
  /** Explicitly serve admin routes without authorization. Default: false (fail-closed). */
  public?: boolean;
}

export function createAutomationPlugin(options: AutomationPluginOptions): Plugin {
  if (!options?.ruleStore || !options?.runStore) {
    throw new Error(
      `createAutomationPlugin: ruleStore and runStore are required — there is ` +
        `no implicit in-memory default. Pass the Drizzle stores from ` +
        `"@honocube/automation/drizzle", your own port implementations, ` +
        `or createMemoryAutomationRuleStore() / createMemoryAutomationRunStore() ` +
        `as an explicit dev/test choice.`
    );
  }
  // No global rules (C4/H7): a seeded rule without a tenant would be
  // invisible to tenant routes and must not fire for tenant events.
  if (options.tenancy?.mode !== "single") {
    for (const rule of options.initialRules ?? []) {
      if (!rule.tenantId) {
        throw new Error(
          `Initial automation rule "${rule.id}" has no tenantId. ` +
            'Set tenantId per rule, or opt into single-tenant mode with tenancy: { mode: "single" }.'
        );
      }
    }
  }
  // Factory-time fail-fast when the deployment shape is declared here
  // (P0.6); otherwise register() asserts with the app-level runtime.
  if (options.runtime !== undefined || options.state !== undefined) {
    assertStoreChoice({
      concern: "automation.rule-store",
      store: options.ruleStore,
      runtime: options.runtime,
      state: options.state,
    });
    assertStoreChoice({
      concern: "automation.run-store",
      store: options.runStore,
      runtime: options.runtime,
      state: options.state,
    });
  }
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
      const initialRules = (options.initialRules ?? []).map((rule) =>
        !rule.tenantId && options.tenancy?.mode === "single"
          ? { ...rule, tenantId: singleTenantScope(options.tenancy).tenantId }
          : rule
      );
      engine = createAutomationEngine({
        ...options,
        initialRules,
        eventBus: ctx.eventBus,
        ruleStore: options.ruleStore,
        runStore: options.runStore,
        runtime: ctx.runtime ?? options.runtime,
        state: ctx.state ?? options.state,
      });
      (ctx.app as any).automationEngine = engine;

      const api = guardPluginApp(ctx.app, authorization, "automation");

      // Every route: requireTenant first (403 unresolved), then scoped
      // engine ops; another tenant's rule is 404, id reuse 409, and an
      // update can never re-stamp tenant (rule theft) (C4).

      api.get("/automations", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const rules = await engine!.getRules(c.req.query("resource"), tenant.scope);
        return c.json({ data: rules });
      });

      api.post("/automations", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json();
        const { tenantId: _bodyTenant, ...rest } = body ?? {};
        if (rest.id && (await engine!.getRule(rest.id, tenant.scope))) {
          return c.json({ error: "Automation rule id already exists", code: "TENANT_ID_CONFLICT" }, 409);
        }
        try {
          const rule = await engine!.addRule(
            { enabled: true, ...rest, tenantId: tenant.tenantId } as AutomationRule,
            tenant.scope
          );
          return c.json({ data: rule }, 201);
        } catch (error: any) {
          if (error instanceof OutboundUrlError) {
            return c.json({ error: error.message, code: error.code, reason: error.reason }, 400);
          }
          if (isPluginTenantConflictError(error)) {
            return c.json({ error: error.message, code: error.code }, 409);
          }
          throw error;
        }
      });

      api.get("/automations/logs", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        return c.json({ data: await engine!.getExecutionLogs(100, tenant.scope) });
      });

      api.get("/automations/:id", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const rule = await engine!.getRule(c.req.param("id"), tenant.scope);
        if (!rule) return c.json({ error: "Automation rule not found" }, 404);
        return c.json({ data: rule });
      });

      api.put("/automations/:id", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        try {
          const { tenantId: _bodyTenant, ...rest } = (await c.req.json()) ?? {};
          const updated = await engine!.updateRule(c.req.param("id"), rest, tenant.scope);
          if (!updated) return c.json({ error: "Automation rule not found" }, 404);
          return c.json({ data: updated });
        } catch (error: any) {
          if (error instanceof OutboundUrlError) {
            return c.json({ error: error.message, code: error.code, reason: error.reason }, 400);
          }
          if (isPluginTenantConflictError(error)) {
            return c.json({ error: error.message, code: error.code }, 409);
          }
          throw error;
        }
      });

      api.delete("/automations/:id", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const removed = await engine!.removeRule(c.req.param("id"), tenant.scope);
        if (!removed) return c.json({ error: "Automation rule not found" }, 404);
        return c.json({ success: removed });
      });

      api.post("/automations/test", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json();
        const rule = body.rule;
        if (!rule) return c.json({ error: "rule definition required" }, 400);
        return c.json(engine!.testRule({ ...rule, tenantId: tenant.tenantId }, body.mockPayload || body.mockEvent || {}));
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
