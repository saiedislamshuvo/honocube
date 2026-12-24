/**
 * createNotificationsPlugin — event-driven notifications (RFC 0003 Phase 3.4).
 *
 * Mounts `/notifications*` and `/notification-rules*` admin routes and
 * dispatches rule matches from the app's event bus. Channel senders
 * (email/slack/telegram/sms) are adapters — `in_app` works out of the box.
 */

import type {
  Plugin,
  PluginContext,
  NotificationRule,
  InAppNotification,
  PluginAuthorizeContext,
  PluginTenancyOptions,
  RuntimeKind,
  RuntimeStateConfig,
} from "@honocube/contracts";
import {
  guardPluginApp,
  requireTenant,
  tenantScopeMatches,
  isPluginTenantConflictError,
  singleTenantScope,
  assertStoreChoice,
} from "@honocube/contracts";
import {
  createNotificationEngine,
  type NotificationStore,
  type ChannelHandler,
  type NotificationEngine,
} from "./engine.js";
import type { NotificationRuleStore } from "./rule-store.js";

export interface NotificationsPluginOptions {
  /**
   * Persistence ports — required; there is no implicit in-memory
   * default (table-ports pattern, audit precedent). Pass the Drizzle
   * stores from `@honocube/notifications/drizzle`, your own port
   * implementations, or the memory factories as an explicit dev/test
   * choice.
   */
  store: NotificationStore;
  ruleStore: NotificationRuleStore;
  initialRules?: NotificationRule[];
  /** Channel adapters — keyed by channel type ("email", "slack", …). */
  channelSenders?: Record<string, ChannelHandler>;
  /** Guards every /notifications and /notification-rules route. */
  authorize?: (c: any, appContext: any, context: PluginAuthorizeContext) => boolean | Promise<boolean>;
  /** Tenant isolation (C4); default multi, `{mode:"single"}` opts out. */
  tenancy?: PluginTenancyOptions;
  /** Explicitly serve admin routes without authorization. Default: false (fail-closed). */
  public?: boolean;
  /** Cap for the in-memory dispatch history. */
  maxHistorySize?: number;
  /** Declared deployment shape (P0.6); app-level runtime via PluginContext takes precedence. */
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
}

export function createNotificationsPlugin(
  options: NotificationsPluginOptions
): Plugin {
  if (!options?.store || !options?.ruleStore) {
    throw new Error(
      `createNotificationsPlugin: store and ruleStore are required — there is ` +
        `no implicit in-memory default. Pass the Drizzle stores from ` +
        `"@honocube/notifications/drizzle", your own port implementations, ` +
        `or createMemoryNotificationStore() / createMemoryNotificationRuleStore() ` +
        `as an explicit dev/test choice.`
    );
  }
  if (options.tenancy?.mode !== "single") {
    for (const rule of options.initialRules ?? []) {
      if (!rule.tenantId) {
        throw new Error(
          `Initial notification rule "${rule.id}" has no tenantId. ` +
            'Set tenantId per rule, or opt into single-tenant mode with tenancy: { mode: "single" }.'
        );
      }
    }
  }
  if (options.runtime !== undefined || options.state !== undefined) {
    assertStoreChoice({
      concern: "notifications.store",
      store: options.store,
      runtime: options.runtime,
      state: options.state,
    });
    assertStoreChoice({
      concern: "notifications.rule-store",
      store: options.ruleStore,
      runtime: options.runtime,
      state: options.state,
    });
  }
  let engine: NotificationEngine | undefined;

  const authorization = { authorize: options.authorize, public: options.public, message: "Unauthorized to manage notifications." };

  return {
    name: "notifications",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/notifications" }, { prefix: "/notification-rules" }], events: true },
    permissions: ["notifications:manage"],
    authorization,

    register(ctx: PluginContext) {
      // The engine subscribes to ctx.eventBus itself — one dispatch path.
      const initialRules = (options.initialRules ?? []).map((rule) =>
        !rule.tenantId && options.tenancy?.mode === "single"
          ? { ...rule, tenantId: singleTenantScope(options.tenancy).tenantId }
          : rule
      );
      engine = createNotificationEngine({
        eventBus: ctx.eventBus,
        store: options.store,
        ruleStore: options.ruleStore,
        initialRules,
        channelHandlers: options.channelSenders,
        maxHistorySize: options.maxHistorySize,
        tenancy: options.tenancy,
        runtime: ctx.runtime ?? options.runtime,
        state: ctx.state ?? options.state,
      });
      (ctx.app as any).notificationEngine = engine;

      const api = guardPluginApp(ctx.app, authorization, "notifications");

      // Every route: requireTenant first (403 unresolved), then scoped
      // store/engine ops; another tenant's object is 404, id reuse 409,
      // mark-all-read touches only the caller's tenant (C4).

      api.get("/notifications", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const readParam = c.req.query("read");
        const read = readParam !== undefined ? readParam === "true" : undefined;
        const limit = c.req.query("limit") ? Number(c.req.query("limit")) : 50;
        const items = (await engine!.store.list(tenant.scope, { read, limit })).filter((n) =>
          tenantScopeMatches(tenant.scope, n.tenantId)
        );
        // count(*) when the store supports it (perf B); custom stores
        // without count fall back to the scoped list length.
        const unreadCount = engine!.store.count
          ? await engine!.store.count(tenant.scope, { read: false })
          : (await engine!.store.list(tenant.scope, { read: false })).filter(
              (n) => tenantScopeMatches(tenant.scope, n.tenantId)
            ).length;
        return c.json({ data: items, total: items.length, unreadCount });
      });

      api.post("/notifications/mark-all-read", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        await c.req.json().catch(() => ({}));
        const count = await engine!.store.markAllAsRead(tenant.scope);
        return c.json({ success: true, updated: count });
      });

      api.delete("/notifications/:id", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const existing = await engine!.store.get(c.req.param("id"), tenant.scope);
        if (!existing || !tenantScopeMatches(tenant.scope, existing.tenantId)) {
          return c.json({ error: "Notification not found" }, 404);
        }
        const removed = await engine!.store.delete(c.req.param("id"), tenant.scope);
        if (!removed) return c.json({ error: "Notification not found" }, 404);
        return c.json({ success: removed });
      });

      api.get("/notification-rules", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const rules = await engine!.getRules(c.req.query("resource"), tenant.scope);
        return c.json({ data: rules, total: rules.length });
      });

      api.post("/notification-rules", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json();
        const { tenantId: _bodyTenant, ...rest } = body ?? {};
        if (rest.id && (await engine!.getRule(rest.id, tenant.scope))) {
          return c.json({ error: "Notification rule id already exists", code: "TENANT_ID_CONFLICT" }, 409);
        }
        try {
          const rule = await engine!.addRule(
            { enabled: true, ...rest, tenantId: tenant.tenantId },
            tenant.scope
          );
          return c.json({ data: rule }, 201);
        } catch (error: any) {
          if (isPluginTenantConflictError(error)) {
            return c.json({ error: error.message, code: error.code }, 409);
          }
          throw error;
        }
      });

      api.put("/notification-rules/:id", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const { tenantId: _bodyTenant, ...rest } = (await c.req.json()) ?? {};
        const updated = await engine!.updateRule(c.req.param("id"), rest, tenant.scope);
        if (!updated) return c.json({ error: "Rule not found" }, 404);
        return c.json({ data: updated });
      });

      api.delete("/notification-rules/:id", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const removed = await engine!.removeRule(c.req.param("id"), tenant.scope);
        if (!removed) return c.json({ error: "Rule not found" }, 404);
        return c.json({ success: removed });
      });

      api.post("/notification-rules/test", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json();
        return c.json(
          engine!.testRule({ ...body.rule, tenantId: tenant.tenantId }, body.mockEvent || {})
        );
      });
    },
  };
}

export { createMemoryNotificationRuleStore } from "./rule-store.js";
export type { NotificationRuleStore } from "./rule-store.js";
export type { NotificationStore, ChannelHandler, NotificationEngine } from "./engine.js";
export { createNotificationEngine, createNotificationStore, createMemoryNotificationStore } from "./engine.js";
export type { InAppNotification };
