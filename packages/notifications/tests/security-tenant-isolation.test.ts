import { describe, it, expect } from "vitest";
import { createApp } from "@honocube/api";
import { tenantScope } from "@honocube/contracts";
import {
  createNotificationsPlugin,
  createNotificationEngine,
  createNotificationStore,
} from "../src/plugin.js";
import { createMemoryNotificationRuleStore } from "../src/rule-store.js";

/** C4/H7 matrix for notifications. */
const ruleB = {
  id: "ruleB",
  name: "B rule",
  enabled: true,
  resource: "orders",
  event: "create",
  template: { title: "Hi {{id}}", body: "Body" },
  channels: [{ type: "in_app" as const }],
  tenantId: "tenant-b",
};
const notifB = {
  id: "notifB",
  title: "B",
  body: "secret",
  severity: "info" as const,
  read: false,
  createdAt: Date.now(),
  tenantId: "tenant-b",
};

function setup() {
  const store = createNotificationStore();
  const ruleStore = createMemoryNotificationRuleStore([{ ...ruleB }]);
  const app = createApp({
    adapter: {} as any,
    getContext: (c: any) => ({ tenantId: c.req.header("x-tenant") || undefined }),
    plugins: [
      createNotificationsPlugin({ authorize: async () => true, store, ruleStore }),
    ],
  } as any);
  const api = app.defineApi({});
  const as = (tenant?: string) => ({
    headers: {
      "content-type": "application/json",
      ...(tenant ? { "x-tenant": tenant } : {}),
    },
  });
  return { api, as, store, ruleStore };
}

describe("C4 notifications tenant isolation", () => {
  it("A cannot list/delete B's notification; mark-all-read is scoped; unresolved 403", async () => {
    const { api, as, store } = setup();
    await store.add({ ...notifB });
    await store.add({ ...notifB, id: "notifA", tenantId: "tenant-a" });
    // Legacy global notification is in nobody's list in multi mode.
    await store.add({ ...notifB, id: "notifGlobal", tenantId: undefined });

    const listA = await (await api.request("/notifications", as("tenant-a"))).json() as any;
    expect(listA.data.map((n: any) => n.id)).toEqual(["notifA"]);
    expect(
      (await api.request("/notifications/notifB", { method: "DELETE", ...as("tenant-a") })).status
    ).toBe(404);

    const marked = await api.request("/notifications/mark-all-read", {
      method: "POST",
      ...as("tenant-a"),
    });
    expect(((await marked.json()) as any).updated).toBe(1);
    expect((await store.get("notifB", tenantScope("tenant-b")))?.read).toBe(false);
    expect((await store.get("notifGlobal", tenantScope("tenant-a")))).toBeUndefined();

    for (const path of ["/notifications", "/notification-rules"]) {
      expect((await api.request(path, as())).status).toBe(403);
    }
    expect(
      (await api.request("/notifications/mark-all-read", { method: "POST", ...as() })).status
    ).toBe(403);
  });

  it("A cannot list/update/delete B's rule (no re-stamp theft); id reuse 409", async () => {
    const { api, as, ruleStore } = setup();
    const rulesA = await (await api.request("/notification-rules", as("tenant-a"))).json() as any;
    expect(rulesA.data).toHaveLength(0);
    expect(
      (await api.request("/notification-rules/ruleB", {
        method: "PUT",
        ...as("tenant-a"),
        body: JSON.stringify({ name: "stolen", tenantId: "tenant-a" }),
      })).status
    ).toBe(404);
    expect(
      (await api.request("/notification-rules/ruleB", { method: "DELETE", ...as("tenant-a") })).status
    ).toBe(404);
    expect((await ruleStore.get("ruleB", tenantScope("tenant-b")))?.name).toBe("B rule");

    const conflict = await api.request("/notification-rules", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({ ...ruleB, name: "clone" }),
    });
    expect(conflict.status).toBe(409);

    const created = await api.request("/notification-rules", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({ ...ruleB, id: "ruleA", tenantId: "tenant-b" }),
    });
    expect(created.status).toBe(201);
    expect(((await created.json()) as any).data.tenantId).toBe("tenant-a");
  });

  it("engine fires only on tenant-equal events (H7)", async () => {
    const store = createNotificationStore();
    const engine = createNotificationEngine({
      store,
      ruleStore: createMemoryNotificationRuleStore(),
      initialRules: [
        { ...ruleB },
        { ...ruleB, id: "global", tenantId: undefined },
      ],
    });
    await engine.processEvent({ resource: "orders", type: "create", data: { id: 1 }, tenantId: "tenant-b" } as any);
    expect(await store.list(tenantScope("tenant-b"))).toHaveLength(1);
    await engine.processEvent({ resource: "orders", type: "create", data: { id: 2 }, tenantId: "tenant-a" } as any);
    expect(await store.list(tenantScope("tenant-a"))).toHaveLength(0);
    expect(await store.list(tenantScope("tenant-b"))).toHaveLength(1);
  });

  it("seeded rule without tenant fails at plugin boot in multi mode", () => {
    expect(() =>
      createNotificationsPlugin({ public: true, store: createNotificationStore(), ruleStore: createMemoryNotificationRuleStore(), initialRules: [{ ...ruleB, tenantId: undefined }] })
    ).toThrow(/no tenantId/);
  });
});
