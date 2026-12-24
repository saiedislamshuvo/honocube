import { describe, it, expect, vi } from "vitest";
import { createApp } from "@honocube/api";
import { tenantScope } from "@honocube/contracts";
import { createAutomationPlugin, createAutomationEngine } from "../src/plugin.js";
import {
  createMemoryAutomationRuleStore,
  createMemoryAutomationRunStore,
} from "../src/store.js";

/** C4/H7 matrix for automation: A cannot list/read/update/delete B's
 * rule (no tenant re-stamp theft), logs are scoped, unresolved 403,
 * id reuse 409, and rules fire only on tenant-equal events. */
const ruleB = {
  id: "ruleB",
  name: "B rule",
  enabled: true,
  resource: "tickets",
  event: "create" as const,
  actions: [{ type: "log_activity" as const, value: "hi" }],
  tenantId: "tenant-b",
};

function setup() {
  const ruleStore = createMemoryAutomationRuleStore([{ ...ruleB }]);
  const runStore = createMemoryAutomationRunStore();
  const app = createApp({
    adapter: {} as any,
    getContext: (c: any) => ({ tenantId: c.req.header("x-tenant") || undefined }),
    plugins: [
      createAutomationPlugin({ authorize: async () => true, ruleStore, runStore }),
    ],
  } as any);
  const api = app.defineApi({});
  const as = (tenant?: string) => ({
    headers: {
      "content-type": "application/json",
      ...(tenant ? { "x-tenant": tenant } : {}),
    },
  });
  return { api, as, ruleStore, runStore };
}

describe("C4 automation tenant isolation", () => {
  it("A cannot list/read/update/delete B's rule; update cannot steal it", async () => {
    const { api, as, ruleStore } = setup();
    const listA = await (await api.request("/automations", as("tenant-a"))).json() as any;
    expect(listA.data).toHaveLength(0);
    expect((await api.request("/automations/ruleB", as("tenant-a"))).status).toBe(404);
    expect(
      (await api.request("/automations/ruleB", {
        method: "PUT",
        ...as("tenant-a"),
        body: JSON.stringify({ name: "stolen", tenantId: "tenant-a" }),
      })).status
    ).toBe(404);
    expect(
      (await api.request("/automations/ruleB", { method: "DELETE", ...as("tenant-a") })).status
    ).toBe(404);
    const stillB = await ruleStore.get("ruleB", tenantScope("tenant-b"));
    expect(stillB?.name).toBe("B rule");
    expect(stillB?.tenantId).toBe("tenant-b");
    expect((await api.request("/automations/ruleB", as("tenant-b"))).status).toBe(200);

    for (const path of ["/automations", "/automations/ruleB", "/automations/logs"]) {
      expect((await api.request(path, as())).status).toBe(403);
    }
  });

  it("cross-tenant id reuse is 409; body tenantId is ignored", async () => {
    const { api, as } = setup();
    const conflict = await api.request("/automations", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({ ...ruleB, name: "clone" }),
    });
    expect(conflict.status).toBe(409);

    const created = await api.request("/automations", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({ ...ruleB, id: "ruleA", tenantId: "tenant-b" }),
    });
    expect(created.status).toBe(201);
    expect(((await created.json()) as any).data.tenantId).toBe("tenant-a");
  });

  it("execution logs are tenant-scoped", async () => {
    const { api, as, runStore } = setup();
    const run = {
      id: "runB", ruleId: "ruleB", ruleName: "B rule", triggerEvent: "create",
      resource: "tickets", recordId: 1, status: "success" as const,
      timestamp: Date.now(), actionsExecuted: 1, actionDetails: [], tenantId: "tenant-b",
    };
    await runStore.record({ ...run });
    await runStore.record({ ...run, id: "runA", tenantId: "tenant-a" });
    const logsA = await (await api.request("/automations/logs", as("tenant-a"))).json() as any;
    expect(logsA.data.map((l: any) => l.id)).toEqual(["runA"]);
  });

  it("engine fires only on tenant-equal events (H7 global rule)", async () => {
    const fetchFn = vi.fn(async () => new Response("ok"));
    const globalRule = {
      ...ruleB,
      id: "global",
      tenantId: undefined,
      actions: [{ type: "webhook_post" as const, target: "https://hooks.test/x" }],
    };
    const engine = createAutomationEngine({
      ruleStore: createMemoryAutomationRuleStore(),
      runStore: createMemoryAutomationRunStore(),
      fetchFn: fetchFn as any,
      initialRules: [{ ...ruleB }, globalRule as any],
    });
    // B's event: only B's rule fires; the global rule does not exfiltrate it.
    const forB = await engine.processEvent({
      resource: "tickets", type: "create", data: { id: 1 }, tenantId: "tenant-b",
    } as any);
    expect(forB.map((r) => r.ruleId)).toEqual(["ruleB"]);
    expect(fetchFn).not.toHaveBeenCalled();
    // Tenant-less event: B's rule does not fire; standalone global does.
    const tenantless = await engine.processEvent({
      resource: "tickets", type: "create", data: { id: 2 },
    } as any);
    expect(tenantless.map((r) => r.ruleId)).toEqual(["global"]);
    // A's event fires neither.
    const forA = await engine.processEvent({
      resource: "tickets", type: "create", data: { id: 3 }, tenantId: "tenant-a",
    } as any);
    expect(forA).toHaveLength(0);
  });

  it("seeded rule without tenant fails at plugin boot in multi mode", () => {
    expect(() =>
      createAutomationPlugin({ public: true, ruleStore: createMemoryAutomationRuleStore(), runStore: createMemoryAutomationRunStore(), initialRules: [{ ...ruleB, tenantId: undefined }] })
    ).toThrow(/no tenantId/);
  });
});
