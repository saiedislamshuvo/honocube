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
  audience: { type: "role", role: "admin" },
  template: { title: "Big order #{{id}}", body: "Total {{total}}", severity: "warning" },
  channels: [{ type: "in_app" }],
};

describe("createNotificationsPlugin — engine, routes, channels (Issue #242)", () => {
  it("evaluates rules on events and stores in-app notifications", async () => {
    const eventBus = createEventBus();
    const store = createNotificationStore();
    const emailChannel = vi.fn(async () => undefined);
    const engine = createNotificationEngine({
      eventBus,
      store,
      ruleStore: createMemoryNotificationRuleStore(),
      resolveRecipients: async (audience) =>
        audience.type === "role"
          ? [
              { id: "user-1", email: "one@example.com" },
              { id: "user-2", email: "two@example.com" },
              { id: "user-1", email: "one@example.com" },
            ]
          : [],
      emailChannel,
      initialRules: [
        { ...rule, channels: [{ type: "in_app" }, { type: "email" }] },
      ],
    });

    eventBus.publish({
      type: "create",
      resource: "orders",
      data: { id: 9, total: 500 },
    });

    await new Promise((r) => setTimeout(r, 10));
    // One inbox row per recipient (duplicate resolver id collapsed),
    // one email per recipient.
    expect(store.list(SYSTEM_TENANT_SCOPE, "user-1")).toHaveLength(1);
    expect(store.list(SYSTEM_TENANT_SCOPE, "user-2")).toHaveLength(1);
    expect(store.list(SYSTEM_TENANT_SCOPE, "user-3")).toHaveLength(0);
    expect(emailChannel).toHaveBeenCalledTimes(2);
    expect(engine.getDispatchedHistory()).toHaveLength(4);
    // Non-matching event is ignored
    eventBus.publish({ type: "create", resource: "orders", data: { id: 10, total: 5 } });
    await new Promise((r) => setTimeout(r, 10));
    expect(store.list(SYSTEM_TENANT_SCOPE, "user-1")).toHaveLength(1);
  });

  it("serves /notifications and /notification-rules admin routes", async () => {
    const eventBus = createEventBus();
    const app = createApp({
      adapter: {} as any,
      eventBus,
      getContext: (c: any) => ({ userId: c.req.header("x-user") || undefined }),
      plugins: [createNotificationsPlugin({ public: true, tenancy: { mode: "single" }, initialRules: [rule], store: createNotificationStore(), ruleStore: createMemoryNotificationRuleStore(), resolveRecipients: async () => [{ id: "user-1" }, { id: "user-2" }] })],
    } as any);
    const api = app.defineApi({});

    // Fire a matching event through the bus (plugin subscribes in register)
    eventBus.publish({ type: "create", resource: "orders", data: { id: 1, total: 999 } });
    await new Promise((r) => setTimeout(r, 10));

    // No resolved user: fail-closed, never a shared inbox.
    expect((await api.request("/notifications")).status).toBe(403);

    const asUser = (user: string) => ({ headers: { "x-user": user } });
    const list = await api.request("/notifications", asUser("user-1"));
    expect(list.status).toBe(200);
    const listJson = await list.json();
    expect(listJson.data.length).toBe(1);
    expect(listJson.data[0].recipientId).toBe("user-1");
    expect(listJson.unreadCount).toBe(1);
    const ownId = listJson.data[0].id;

    // Another user cannot read/mark/delete user-1's notification.
    const otherList = await (await api.request("/notifications", asUser("user-2"))).json() as any;
    expect(otherList.data.map((n: any) => n.id)).not.toContain(ownId);
    expect((await api.request(`/notifications/${ownId}/read`, { method: "POST", ...asUser("user-2") })).status).toBe(404);
    expect((await api.request(`/notifications/${ownId}`, { method: "DELETE", ...asUser("user-2") })).status).toBe(404);

    // Own mark-read works; mark-all only touches the caller's inbox.
    expect((await api.request(`/notifications/${ownId}/read`, { method: "POST", ...asUser("user-1") })).status).toBe(200);
    const markAll = await api.request("/notifications/mark-all-read", { method: "POST", ...asUser("user-2") });
    expect(markAll.status).toBe(200);
    expect(((await markAll.json()) as any).updated).toBe(1);

    // Unsupported channel is a loud 400, never silently stored.
    const slackRule = await api.request("/notification-rules", {
      method: "POST",
      headers: { "content-type": "application/json", "x-user": "user-1" },
      body: JSON.stringify({ ...rule, id: "slack-rule", channels: [{ type: "slack" }] }),
    });
    expect(slackRule.status).toBe(400);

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
      list: (_scope: any, recipientId: string) => seen.filter((n) => n.recipientId === recipientId),
      get: (id: string, _scope: any, recipientId: string) =>
        seen.find((n) => n.id === id && n.recipientId === recipientId),
      markAsRead: (id: string, _scope: any, recipientId: string) => {
        const n = seen.find((x) => x.id === id && x.recipientId === recipientId);
        if (n) n.read = true;
        return Boolean(n);
      },
      markAllAsRead: (_scope: any, recipientId: string) =>
        seen.filter((n) => n.recipientId === recipientId).length,
      delete: (id: string, _scope: any, recipientId: string) => {
        const i = seen.findIndex((n) => n.id === id && n.recipientId === recipientId);
        if (i >= 0) seen.splice(i, 1);
        return i >= 0;
      },
      clear: (_scope: any, recipientId: string) => {
        for (let i = seen.length - 1; i >= 0; i--) {
          if (seen[i]!.recipientId === recipientId) seen.splice(i, 1);
        }
      },
    };
    const engine = createNotificationEngine({
      store: customStore,
      ruleStore: createMemoryNotificationRuleStore(),
      resolveRecipients: async () => [{ id: "user-1" }],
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
      plugins: [createNotificationsPlugin({ public: true, tenancy: { mode: "single" }, authorize: async () => false, store: createNotificationStore(), ruleStore: createMemoryNotificationRuleStore(), resolveRecipients: async () => [] })],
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
