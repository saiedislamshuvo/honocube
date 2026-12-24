import { SYSTEM_TENANT_SCOPE } from "@honocube/contracts";
import { describe, it, expect, vi } from "vitest";
import { createApp, createEventBus } from "@honocube/api";
import {
  createNotificationsPlugin,
  createNotificationEngine,
  createNotificationStore,
  createMemoryNotificationRuleStore,
} from "../src/plugin.js";
import type { NotificationRule, InAppNotification } from "@honocube/contracts";

const rule: NotificationRule = {
  id: "rule-high-value",
  name: "High Value Alert",
  enabled: true,
  resource: "orders",
  event: "create",
  conditions: [{ field: "total", operator: "greater_than", value: 100 }],
  template: { title: "Big order #{{id}}", body: "Total {{total}}", severity: "warning" },
  channels: [{ type: "in_app" }],
};

describe("createNotificationsPlugin — engine, routes, channels (Issue #242)", () => {
  it("evaluates rules on events and stores in-app notifications", async () => {
    const eventBus = createEventBus();
    const store = createNotificationStore();
    const slackSender = vi.fn();
    const engine = createNotificationEngine({
      eventBus,
      store,
      ruleStore: createMemoryNotificationRuleStore(),
      initialRules: [
        { ...rule, channels: [{ type: "in_app" }, { type: "slack", target: "#ops" }] },
      ],
      channelHandlers: { slack: slackSender },
    });

    eventBus.publish({
      type: "create",
      resource: "orders",
      data: { id: 9, total: 500 },
    });

    await new Promise((r) => setTimeout(r, 10));
    expect(store.list(SYSTEM_TENANT_SCOPE)).toHaveLength(1);
    expect(slackSender).toHaveBeenCalledTimes(1);
    expect(engine.getDispatchedHistory()).toHaveLength(2);
    // Non-matching event is ignored
    eventBus.publish({ type: "create", resource: "orders", data: { id: 10, total: 5 } });
    await new Promise((r) => setTimeout(r, 10));
    expect(store.list(SYSTEM_TENANT_SCOPE)).toHaveLength(1);
  });

  it("serves /notifications and /notification-rules admin routes", async () => {
    const eventBus = createEventBus();
    const app = createApp({
      adapter: {} as any,
      eventBus,
      plugins: [createNotificationsPlugin({ public: true, tenancy: { mode: "single" }, initialRules: [rule], store: createNotificationStore(), ruleStore: createMemoryNotificationRuleStore() })],
    });
    const api = app.defineApi({});

    // Fire a matching event through the bus (plugin subscribes in register)
    eventBus.publish({ type: "create", resource: "orders", data: { id: 1, total: 999 } });
    await new Promise((r) => setTimeout(r, 10));

    const list = await api.request("/notifications");
    expect(list.status).toBe(200);
    const listJson = await list.json();
    expect(listJson.data.length).toBe(1);
    expect(listJson.unreadCount).toBe(1);

    const markAll = await api.request("/notifications/mark-all-read", { method: "POST" });
    expect(markAll.status).toBe(200);
    expect(((await markAll.json()) as any).updated).toBe(1);

    const rules = await api.request("/notification-rules");
    expect(((await rules.json()) as any).data).toHaveLength(1);

    const tested = await api.request("/notification-rules/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ rule, mockEvent: { data: { id: 2, total: 500 } } }),
    });
    expect(tested.status).toBe(200);
    expect(((await tested.json()) as any).matched).toBe(true);
  });

  it("supports custom NotificationStore ports (four-mode contract)", async () => {
    const seen: InAppNotification[] = [];
    const customStore = {
      add: (n: InAppNotification) => {
        seen.push(n);
        return n;
      },
      list: () => seen,
      get: (id: string) => seen.find((n) => n.id === id),
      markAsRead: (id: string) => {
        const n = seen.find((x) => x.id === id);
        if (n) n.read = true;
        return Boolean(n);
      },
      markAllAsRead: () => seen.length,
      delete: (id: string) => {
        const i = seen.findIndex((n) => n.id === id);
        if (i >= 0) seen.splice(i, 1);
        return i >= 0;
      },
      clear: () => {
        seen.length = 0;
      },
    };
    const engine = createNotificationEngine({
      store: customStore,
      ruleStore: createMemoryNotificationRuleStore(),
      initialRules: [rule],
    });
    await engine.processEvent({
      id: "e1",
      type: "create",
      resource: "orders",
      data: { id: 3, total: 200 },
      timestamp: Date.now(),
    } as any);
    expect(seen).toHaveLength(1);
  });

  it("guards every route with the plugin authorize hook", async () => {
    const app = createApp({
      adapter: {} as any,
      plugins: [createNotificationsPlugin({ public: true, tenancy: { mode: "single" }, authorize: async () => false, store: createNotificationStore(), ruleStore: createMemoryNotificationRuleStore() })],
    });
    const api = app.defineApi({});
    expect((await api.request("/notifications")).status).toBe(403);
    expect((await api.request("/notification-rules")).status).toBe(403);
  });

  it("registers nothing when no plugin is passed (Tier-1 boots clean)", async () => {
    const app = createApp({ adapter: {} as any });
    const api = app.defineApi({});
    expect((await api.request("/notifications")).status).toBe(404);
  });
});
