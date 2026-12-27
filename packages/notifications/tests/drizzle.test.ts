import { SYSTEM_TENANT_SCOPE } from "@honocube/contracts";
import { describe, expect, it } from "vitest";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createNotificationEngine } from "../src/plugin.js";
import { createDrizzleNotificationStore, createDrizzleNotificationRuleStore } from "../src/drizzle.js";
import { declareNotificationTable, declareNotificationRuleTable } from "../src/schema/sqlite.js";
import type { NotificationRule } from "@honocube/contracts";

const rule: NotificationRule = {
  id: "persistent-rule",
  name: "Durable rule",
  enabled: true,
  resource: "tickets",
  event: "create",
  conditions: [{ field: "priority", operator: "equals", value: "urgent" }],
  audience: { type: "user", userId: "user-1" },
  template: { title: "Ticket {{id}}", body: "Urgent" },
  channels: [{ type: "in_app" }],
};

describe("Durable notifications (issue #351)", () => {
  it("restores stored rules and notifications between engine instances", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    await client.execute(`CREATE TABLE notifications (id TEXT PRIMARY KEY, recipient_id TEXT NOT NULL, rule_id TEXT, title TEXT NOT NULL, body TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'info', resource TEXT, record_id TEXT, data TEXT, read INTEGER NOT NULL DEFAULT false, created_at INTEGER NOT NULL, tenant_id TEXT)`);
    await client.execute(`CREATE TABLE notification_rules (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, enabled INTEGER NOT NULL DEFAULT true, resource TEXT NOT NULL, event TEXT, conditions TEXT, match_all INTEGER, audience TEXT NOT NULL, template TEXT NOT NULL, channels TEXT NOT NULL, tenant_id TEXT)`);
    const store = createDrizzleNotificationStore({ db, table: declareNotificationTable() });
    const rules = createDrizzleNotificationRuleStore({ db, table: declareNotificationRuleTable() });
    const engine = createNotificationEngine({ store, ruleStore: rules, resolveRecipients: async () => [{ id: "user-1" }], initialRules: [rule] });
    const results = await engine.processEvent({ resource: "tickets", type: "create", data: { id: 7, priority: "urgent" } } as any);
    expect(results).toHaveLength(1);
    expect(await store.list(SYSTEM_TENANT_SCOPE, "user-1")).toHaveLength(1);
    expect(await engine.getRules()).toHaveLength(1);
    const restored = createNotificationEngine({ store, ruleStore: rules, resolveRecipients: async () => [{ id: "user-1" }] });
    expect(await restored.getRules()).toHaveLength(1);
    expect(await restored.store.markAllAsRead(SYSTEM_TENANT_SCOPE, "user-1")).toBe(1);
    expect(await restored.store.list(SYSTEM_TENANT_SCOPE, "user-1", { read: true })).toHaveLength(1);
    expect((await restored.updateRule(rule.id, { enabled: false }))?.enabled).toBe(false);
    expect(await restored.removeRule(rule.id)).toBe(true);
  });
});

describe("Notification store SQL pushdown (perf B)", () => {
  it("counts unread with count(*), lists read+limit, and mark-all-read returns the tenant-scoped count", async () => {
    const { tenantScope } = await import("@honocube/contracts");
    const { createNotificationStore } = await import("../src/engine.js");
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    await client.execute(`CREATE TABLE notifications (id TEXT PRIMARY KEY, recipient_id TEXT NOT NULL, rule_id TEXT, title TEXT NOT NULL, body TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'info', resource TEXT, record_id TEXT, data TEXT, read INTEGER NOT NULL DEFAULT false, created_at INTEGER NOT NULL, tenant_id TEXT)`);
    const store = createDrizzleNotificationStore({ db, table: declareNotificationTable() });
    for (let i = 0; i < 10; i++) {
      await store.add({
        id: `a${i}`, recipientId: "user-a", title: "t", body: "b", severity: "info",
        read: i < 4, createdAt: i, tenantId: "tenant-a",
      } as any);
    }
    await store.add({
      id: "b0", recipientId: "user-b", title: "t", body: "b", severity: "info",
      read: false, createdAt: 99, tenantId: "tenant-b",
    } as any);

    const scopeA = tenantScope("tenant-a");
    expect(await store.count!(scopeA, "user-a", { read: false })).toBe(6);
    expect(await store.count!(scopeA, "user-a")).toBe(10);
    expect(await store.count!(scopeA, "user-b")).toBe(0);
    expect(await store.count!(tenantScope("tenant-b"), "user-b", { read: false })).toBe(1);
    // read + limit in SQL: newest unread first, full page.
    const page = await store.list(scopeA, "user-a", { read: false, limit: 3 });
    expect(page.map((n) => n.id)).toEqual(["a9", "a8", "a7"]);

    // Single UPDATE: only tenant-a's 6 unread change; tenant-b untouched.
    expect(await store.markAllAsRead(scopeA, "user-a")).toBe(6);
    expect(await store.count!(scopeA, "user-a", { read: false })).toBe(0);
    expect(await store.count!(tenantScope("tenant-b"), "user-b", { read: false })).toBe(1);
    expect(await store.markAllAsRead(scopeA, "user-a")).toBe(0);

    // Memory store implements the same optional count.
    const memory = createNotificationStore();
    await memory.add({ id: "m1", recipientId: "user-a", title: "t", body: "b", severity: "info", read: false, createdAt: 1, tenantId: "tenant-a" } as any);
    await memory.add({ id: "m2", recipientId: "user-a", title: "t", body: "b", severity: "info", read: true, createdAt: 2, tenantId: "tenant-a" } as any);
    expect(await memory.count!(scopeA, "user-a", { read: false })).toBe(1);
    expect(await memory.count!(scopeA, "user-a")).toBe(2);
  });

  it("dispatch passes the event resource to the rule store", async () => {
    const { createMemoryNotificationRuleStore } = await import("../src/rule-store.js");
    const inner = createMemoryNotificationRuleStore([
      { id: "r-tickets", name: "tickets", enabled: true, resource: "tickets", event: "create", audience: { type: "all" },
        template: { title: "t", body: "b" }, channels: [{ type: "in_app" }], tenantId: "tenant-a" } as any,
      { id: "r-orders", name: "orders", enabled: true, resource: "orders", event: "create", audience: { type: "all" },
        template: { title: "t", body: "b" }, channels: [{ type: "in_app" }], tenantId: "tenant-a" } as any,
    ]);
    const seen: Array<string | undefined> = [];
    const ruleStore = {
      ...inner,
      list(scope: any, resource?: string) {
        seen.push(resource);
        return inner.list(scope, resource);
      },
    };
    const { createNotificationStore } = await import("../src/engine.js");
    const engine = createNotificationEngine({ store: createNotificationStore(), ruleStore: ruleStore as any, resolveRecipients: async () => [{ id: "user-1" }] });
    const results = await engine.processEvent({
      resource: "tickets", type: "create", data: { id: 1 }, tenantId: "tenant-a",
    } as any);
    expect(seen).toContain("tickets");
    expect(results).toHaveLength(1);
    expect(results[0]!.ruleId).toBe("r-tickets");
  });
});
