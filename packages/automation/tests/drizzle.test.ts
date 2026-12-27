import { describe, expect, it } from "vitest";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createApp } from "@honocube/api";
import { createAutomationEngine, createAutomationPlugin } from "../src/plugin.js";
import { createDrizzleAutomationRuleStore, createDrizzleAutomationRunStore } from "../src/drizzle.js";
import { declareAutomationRuleTable, declareAutomationRunTable } from "../src/schema/sqlite.js";
import type { AutomationRule } from "@honocube/contracts";
import { SYSTEM_TENANT_SCOPE } from "@honocube/contracts";

const rule: AutomationRule = {
  id: "auto-persistent",
  name: "Persist urgent work",
  enabled: true,
  resource: "tickets",
  event: "create",
  conditions: [{ field: "priority", operator: "equals", value: "urgent" }],
  actions: [{ type: "update_field", target: "tier", value: "urgent" }],
};

async function createDatabase() {
  const client = createClient({ url: ":memory:" });
  const db = drizzle(client);
  await client.execute(`CREATE TABLE automation_rules (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT,
    enabled INTEGER NOT NULL DEFAULT true, resource TEXT NOT NULL, event TEXT,
    from_state TEXT, to_state TEXT, conditions TEXT, match_all INTEGER,
    condition_groups TEXT, condition_groups_match_all INTEGER,
    actions TEXT NOT NULL, tenant_id TEXT
  )`);
  await client.execute(`CREATE TABLE automation_runs (
    id TEXT PRIMARY KEY, rule_id TEXT NOT NULL, rule_name TEXT NOT NULL,
    trigger_event TEXT NOT NULL, resource TEXT NOT NULL, record_id TEXT,
    status TEXT NOT NULL, timestamp INTEGER NOT NULL,
    actions_executed INTEGER NOT NULL DEFAULT 0, action_details TEXT, tenant_id TEXT
  )`);
  return { client, db };
}

describe("Drizzle automation persistence (issue #349)", () => {
  it("retains rules and run logs and evaluates them through the async engine", async () => {
    const { db } = await createDatabase();
    const rules = createDrizzleAutomationRuleStore({ db, table: declareAutomationRuleTable() });
    const runs = createDrizzleAutomationRunStore({ db, table: declareAutomationRunTable() });
    const engine = createAutomationEngine({ initialRules: [rule], ruleStore: rules, runStore: runs });

    expect(await engine.getRules()).toHaveLength(1);
    const [result] = await engine.processEvent({
      resource: "tickets", type: "create", data: { id: 17, priority: "urgent" },
    } as any);
    expect(result.actionsExecuted).toBe(1);
    expect(await runs.list(SYSTEM_TENANT_SCOPE, 1)).toHaveLength(1);

    const restored = createDrizzleAutomationRuleStore({ db, table: declareAutomationRuleTable() });
    expect((await restored.get(rule.id, SYSTEM_TENANT_SCOPE))?.actions).toEqual(rule.actions);
    expect((await restored.get(rule.id, SYSTEM_TENANT_SCOPE))?.enabled).toBe(true);
    expect((await restored.update(rule.id, { enabled: false }, SYSTEM_TENANT_SCOPE))?.enabled).toBe(false);
    expect(await restored.delete(rule.id, SYSTEM_TENANT_SCOPE)).toBe(true);
    expect(await restored.get(rule.id, SYSTEM_TENANT_SCOPE)).toBeUndefined();
  });

  it("await persistent stores in plugin management routes", async () => {
    const { db } = await createDatabase();
    const app = createApp({
      adapter: {} as any,
      plugins: [createAutomationPlugin({ public: true, tenancy: { mode: "single" }, initialRules: [rule],
        ruleStore: createDrizzleAutomationRuleStore({ db, table: declareAutomationRuleTable() }),
        runStore: createDrizzleAutomationRunStore({ db, table: declareAutomationRunTable() }),
      })],
    });
    const api = app.defineApi({});
    expect(((await (await api.request("/automations")).json()) as any).data).toHaveLength(1);
    expect(((await (await api.request(`/automations/${rule.id}`)).json()) as any).data.id).toBe(rule.id);
    expect(((await (await api.request(`/automations/${rule.id}`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: false }),
    })).json()) as any).data.enabled).toBe(false);
  });
});

describe("Automation dispatch resource pushdown (perf B)", () => {
  it("processEvent passes the event resource and only matching/wildcard rules run", async () => {
    const { createMemoryAutomationRuleStore } = await import("../src/store.js");
    const mk = (id: string, resource: string) => ({
      id, name: id, enabled: true, resource, event: "create",
      actions: [{ type: "log_activity" }], tenantId: "tenant-a",
    }) as any;
    const inner = createMemoryAutomationRuleStore([
      mk("r-tickets", "tickets"), mk("r-orders", "orders"), mk("r-all", "*"),
    ]);
    const seen: Array<string | undefined> = [];
    const ruleStore = {
      ...inner,
      list(scope: any, resource?: string) {
        seen.push(resource);
        return inner.list(scope, resource);
      },
    };
    const { createMemoryAutomationRunStore } = await import("../src/store.js");
    const engine = createAutomationEngine({ ruleStore: ruleStore as any, runStore: createMemoryAutomationRunStore() });
    const results = await engine.processEvent({
      resource: "tickets", type: "create", data: { id: 1 }, tenantId: "tenant-a",
    } as any);
    expect(seen).toContain("tickets");
    expect(results.map((r) => r.ruleId).sort()).toEqual(["r-all", "r-tickets"]);
    // getRules passes the resource through too ("*" still means all).
    seen.length = 0;
    expect(await engine.getRules("orders")).toHaveLength(2);
    expect(seen).toContain("orders");
    expect(await engine.getRules("*")).toHaveLength(3);
  });
});
