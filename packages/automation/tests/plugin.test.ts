import { describe, it, expect, vi } from "vitest";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createApp, createDrizzleAdapter, createEventBus } from "@honocube/api";
import {
  createAutomationPlugin,
  createAutomationEngine,
  createMemoryAutomationRuleStore,
  createMemoryAutomationRunStore,
} from "../src/plugin.js";
import type { AutomationRule } from "@honocube/contracts";
import { SYSTEM_TENANT_SCOPE } from "@honocube/contracts";

const rule: AutomationRule = {
  id: "auto-1",
  name: "Tag urgent tickets",
  enabled: true,
  resource: "tickets",
  event: "create",
  conditions: [{ field: "priority", operator: "equals", value: "urgent" }],
  actions: [
    { type: "update_field", target: "assignedTier", value: "Tier-3" },
    { type: "log_activity", value: "escalated {{id}}" },
  ],
};

async function setup() {
  const client = createClient({ url: ":memory:" });
  const db = drizzle(client);
  await client.execute(`CREATE TABLE posts (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)`);
  return { client, db, adapter: createDrizzleAdapter(db, { dialect: "sqlite" }) };
}

describe("createAutomationPlugin — engine, stores, routes (Issue #244)", () => {
  it("runs real actions through ports (no fake success)", async () => {
    const recordCreator = vi.fn(async (collection: string, data: any) => ({ id: 1, collection, ...data }));
    const fetchFn = vi.fn(async () => new Response("ok", { status: 200 }));
    const engine = createAutomationEngine({
      ruleStore: createMemoryAutomationRuleStore(),
      runStore: createMemoryAutomationRunStore(),
      recordCreator: recordCreator as any,
      fetchFn: fetchFn as any,
      initialRules: [
        {
          ...rule,
          actions: [
            { type: "create_record", target: "tasks", value: { title: "Follow up #{{id}}" } },
            { type: "webhook_post", target: "https://hooks.test/a" },
          ],
        },
      ],
    });

    const results = await engine.processEvent({
      id: "e1",
      type: "create",
      resource: "tickets",
      data: { id: 7, priority: "urgent" },
      timestamp: Date.now(),
    } as any);

    expect(results[0].actionsExecuted).toBe(2);
    expect(recordCreator).toHaveBeenCalledWith("tasks", { title: "Follow up #7" }, expect.objectContaining({ rule: expect.objectContaining({ id: rule.id }) }));
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // Without a recordCreator the action refuses honestly
    const bare = createAutomationEngine({
      ruleStore: createMemoryAutomationRuleStore(),
      runStore: createMemoryAutomationRunStore(),
      initialRules: [{ ...rule, actions: [{ type: "create_record", target: "tasks", value: {} }] }],
    });
    const bareResult = await bare.processEvent({
      id: "e2",
      type: "create",
      resource: "tickets",
      data: { id: 8, priority: "urgent" },
      timestamp: Date.now(),
    } as any);
    expect(bareResult[0].actionDetails[0].result.created).toBe(false);
  });

  it("stores rules and runs behind the ports (mode 1 + custom port)", async () => {
    const ruleStore = createMemoryAutomationRuleStore();
    const runStore = createMemoryAutomationRunStore(10);
    const engine = createAutomationEngine({ ruleStore, runStore, initialRules: [rule] });
    expect(ruleStore.list(SYSTEM_TENANT_SCOPE)).toHaveLength(1);

    await engine.processEvent({
      id: "e3",
      type: "create",
      resource: "tickets",
      data: { id: 1, priority: "urgent" },
      timestamp: Date.now(),
    } as any);
    expect((await runStore.list(SYSTEM_TENANT_SCOPE)).length).toBe(1);
  });

  it("serves /automations admin routes and processes bus events via the plugin", async () => {
    const { adapter } = await setup();
    const eventBus = createEventBus();
    const runStore = createMemoryAutomationRunStore();
    const app = createApp({
      adapter,
      eventBus,
      plugins: [createAutomationPlugin({ public: true, tenancy: { mode: "single" }, initialRules: [rule], ruleStore: createMemoryAutomationRuleStore(), runStore })],
    });
    const api = app.defineApi({});

    eventBus.publish({ type: "create", resource: "tickets", data: { id: 4, priority: "urgent" } });
    await new Promise((r) => setTimeout(r, 10));

    const list = await api.request("/automations");
    expect(((await list.json()) as any).data).toHaveLength(1);
    const logs = await api.request("/automations/logs");
    expect(((await logs.json()) as any).data.length).toBeGreaterThanOrEqual(1);
    const one = await api.request("/automations/auto-1");
    expect(one.status).toBe(200);

    const denyApp = createApp({
      adapter,
      plugins: [createAutomationPlugin({ public: true, tenancy: { mode: "single" }, authorize: async () => false, ruleStore: createMemoryAutomationRuleStore(), runStore: createMemoryAutomationRunStore() })],
    });
    expect((await denyApp.defineApi({}).request("/automations")).status).toBe(403);
  });

  it("registers nothing when no plugin is passed (Tier-1 boots clean)", async () => {
    const { adapter } = await setup();
    const app = createApp({ adapter });
    expect((await app.defineApi({}).request("/automations")).status).toBe(404);
  });
});
