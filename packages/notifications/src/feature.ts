/**
 * createNotificationsFeature — event-driven notifications (RFC 0003 Phase 3.4).
 *
 * Mounts `/notifications*` and `/notification-rules*` admin routes and
 * dispatches rule matches from the app's event bus. Channel senders
 * (email/slack/telegram/sms) are adapters — `in_app` works out of the box.
 */

import type {
  Feature,
  FeatureContext,
  NotificationRule,
  InAppNotification,
} from "@honocube/contracts";
import {
  createNotificationEngine,
  createNotificationStore,
  type NotificationStore,
  type ChannelHandler,
  type NotificationEngine,
} from "./engine.js";
import { createMemoryNotificationRuleStore, type NotificationRuleStore } from "./rule-store.js";

export interface NotificationsFeatureOptions {
  store?: NotificationStore;
  ruleStore?: NotificationRuleStore;
  initialRules?: NotificationRule[];
  /** Channel adapters — keyed by channel type ("email", "slack", …). */
  channelSenders?: Record<string, ChannelHandler>;
  /** Guards every /notifications and /notification-rules route. */
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
  /** Cap for the in-memory dispatch history. */
  maxHistorySize?: number;
}

export function createNotificationsFeature(
  options: NotificationsFeatureOptions = {}
): Feature {
  let engine: NotificationEngine | undefined;

  return {
    name: "notifications",

    register(ctx: FeatureContext) {
      // The engine subscribes to ctx.eventBus itself — one dispatch path.
      engine = createNotificationEngine({
        eventBus: ctx.eventBus,
        store: options.store ?? createNotificationStore(),
        ruleStore: options.ruleStore ?? createMemoryNotificationRuleStore(options.initialRules),
        channelHandlers: options.channelSenders,
        maxHistorySize: options.maxHistorySize,
      });
      (ctx.app as any).notificationEngine = engine;

      const api = ctx.app;
      const guard = async (c: any): Promise<Response | null> => {
        if (!options.authorize) return null;
        const appContext = c.get?.("appContext") || {};
        const ok = await options.authorize(c, appContext);
        return ok ? null : c.json({ error: "Unauthorized to manage notifications." }, 403);
      };

      api.get("/notifications", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const readParam = c.req.query("read");
        const read = readParam !== undefined ? readParam === "true" : undefined;
        const tenantId = c.req.query("tenantId");
        const limit = c.req.query("limit") ? Number(c.req.query("limit")) : 50;
        const items = await engine!.store.list({ read, tenantId, limit });
        const unreadCount = (await engine!.store.list({ read: false, tenantId })).length;
        return c.json({ data: items, total: items.length, unreadCount });
      });

      api.post("/notifications/mark-all-read", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const body = await c.req.json().catch(() => ({}));
        const count = await engine!.store.markAllAsRead(body.tenantId || c.get?.("tenantId"));
        return c.json({ success: true, updated: count });
      });

      api.delete("/notifications/:id", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const removed = await engine!.store.delete(c.req.param("id"));
        return c.json({ success: removed });
      });

      api.get("/notification-rules", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const rules = await engine!.getRules(c.req.query("resource"));
        return c.json({ data: rules, total: rules.length });
      });

      api.post("/notification-rules", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const body = await c.req.json();
        const rule = await engine!.addRule({ enabled: true, ...body });
        return c.json({ data: rule }, 201);
      });

      api.put("/notification-rules/:id", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const updated = await engine!.updateRule(c.req.param("id"), await c.req.json());
        if (!updated) return c.json({ error: "Rule not found" }, 404);
        return c.json({ data: updated });
      });

      api.delete("/notification-rules/:id", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        return c.json({ success: await engine!.removeRule(c.req.param("id")) });
      });

      api.post("/notification-rules/test", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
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
