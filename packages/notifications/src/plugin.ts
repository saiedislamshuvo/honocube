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
} from "@honocube/contracts";
import { guardPluginApp } from "@honocube/contracts";
import {
  createNotificationEngine,
  createNotificationStore,
  type NotificationStore,
  type ChannelHandler,
  type NotificationEngine,
} from "./engine.js";
import { createMemoryNotificationRuleStore, type NotificationRuleStore } from "./rule-store.js";

export interface NotificationsPluginOptions {
  store?: NotificationStore;
  ruleStore?: NotificationRuleStore;
  initialRules?: NotificationRule[];
  /** Channel adapters — keyed by channel type ("email", "slack", …). */
  channelSenders?: Record<string, ChannelHandler>;
  /** Guards every /notifications and /notification-rules route. */
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
  /** Explicitly serve admin routes without authorization. Default: false (fail-closed). */
  public?: boolean;
  /** Cap for the in-memory dispatch history. */
  maxHistorySize?: number;
}

/** Tenant scope comes from resolved request context only — never query/body. */
const resolvedTenantId = (c: any): string | undefined => {
  const appContext = c.get?.("appContext") || {};
  const value =
    c.get?.("tenantId") ?? appContext.tenantId ?? appContext.tenant?.id ?? appContext.user?.tenantId;
  return value != null ? String(value) : undefined;
};

export function createNotificationsPlugin(
  options: NotificationsPluginOptions = {}
): Plugin {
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
      engine = createNotificationEngine({
        eventBus: ctx.eventBus,
        store: options.store ?? createNotificationStore(),
        ruleStore: options.ruleStore ?? createMemoryNotificationRuleStore(options.initialRules),
        channelHandlers: options.channelSenders,
        maxHistorySize: options.maxHistorySize,
      });
      (ctx.app as any).notificationEngine = engine;

      const api = guardPluginApp(ctx.app, authorization, "notifications");

      api.get("/notifications", async (c: any) => {
        const readParam = c.req.query("read");
        const read = readParam !== undefined ? readParam === "true" : undefined;
        const tenantId = resolvedTenantId(c);
        const limit = c.req.query("limit") ? Number(c.req.query("limit")) : 50;
        const items = await engine!.store.list({ read, tenantId, limit });
        const unreadCount = (await engine!.store.list({ read: false, tenantId })).length;
        return c.json({ data: items, total: items.length, unreadCount });
      });

      api.post("/notifications/mark-all-read", async (c: any) => {
        await c.req.json().catch(() => ({}));
        const count = await engine!.store.markAllAsRead(resolvedTenantId(c));
        return c.json({ success: true, updated: count });
      });

      api.delete("/notifications/:id", async (c: any) => {
        const removed = await engine!.store.delete(c.req.param("id"));
        return c.json({ success: removed });
      });

      api.get("/notification-rules", async (c: any) => {
        const rules = await engine!.getRules(c.req.query("resource"));
        return c.json({ data: rules, total: rules.length });
      });

      api.post("/notification-rules", async (c: any) => {
        const body = await c.req.json();
        const rule = await engine!.addRule({ enabled: true, ...body, tenantId: resolvedTenantId(c) });
        return c.json({ data: rule }, 201);
      });

      api.put("/notification-rules/:id", async (c: any) => {
        const updated = await engine!.updateRule(c.req.param("id"), { ...(await c.req.json()), tenantId: resolvedTenantId(c) });
        if (!updated) return c.json({ error: "Rule not found" }, 404);
        return c.json({ data: updated });
      });

      api.delete("/notification-rules/:id", async (c: any) => {
        return c.json({ success: await engine!.removeRule(c.req.param("id")) });
      });

      api.post("/notification-rules/test", async (c: any) => {
        const body = await c.req.json();
        return c.json(engine!.testRule(body.rule, body.mockEvent || {}));
      });
    },
  };
}

export { createMemoryNotificationRuleStore } from "./rule-store.js";
export type { NotificationRuleStore } from "./rule-store.js";
export type { NotificationStore, ChannelHandler, NotificationEngine } from "./engine.js";
export { createNotificationEngine, createNotificationStore } from "./engine.js";
export type { InAppNotification };
