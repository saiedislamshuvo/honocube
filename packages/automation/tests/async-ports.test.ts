import { describe, expect, it } from "vitest";
import { createAutomationEngine, createMemoryAutomationRuleStore, createMemoryAutomationRunStore } from "../src/plugin.js";
import type { AutomationRuleStore, AutomationRunStore } from "../src/store.js";
import type { AutomationExecutionResult, AutomationRule } from "@honocube/contracts";

const delayed = async <T>(value: T): Promise<T> => {
  await Promise.resolve();
  return value;
};

const rule: AutomationRule = {
  id: "async-rule",
  name: "Persistent automation",
  enabled: true,
  resource: "tickets",
  event: "create",
  actions: [{ type: "log_activity", value: "Processed {{id}}" }],
};

describe("asynchronous automation persistence ports (issue #347)", () => {
  it("awaits seed, rule retrieval and execution logging", async () => {
    const rules = new Map<string, AutomationRule>();
    const runs: AutomationExecutionResult[] = [];
    const ruleStore: AutomationRuleStore = {
      add: async (value) => { await delayed(undefined); rules.set(value.id, value); return value; },
      get: async (id) => delayed(rules.get(id)),
      list: async () => delayed([...rules.values()]),
      update: async (id, updates) => {
        const current = rules.get(id);
        if (!current) return delayed(undefined);
        const updated = { ...current, ...updates, id };
        rules.set(id, updated);
        return delayed(updated);
      },
      delete: async (id) => delayed(rules.delete(id)),
    };
    const runStore: AutomationRunStore = {
      record: async (result) => { await delayed(undefined); runs.push(result); },
      list: async (_scope, limit) => delayed(limit ? runs.slice(0, limit) : runs),
      clear: async () => { await delayed(undefined); runs.length = 0; },
    };
    const engine = createAutomationEngine({ ruleStore, runStore, initialRules: [rule] });

    await engine.processEvent({ resource: "tickets", type: "create", data: { id: 42 } } as any);
    expect(await engine.getRules()).toHaveLength(1);
    expect(await engine.getRule("async-rule")).toMatchObject(rule);
    expect(runs).toHaveLength(1);
    expect(runs[0].recordId).toBe(42);
    expect(await engine.getExecutionLogs()).toHaveLength(1);
    expect((await engine.updateRule(rule.id, { name: "Updated" }))?.name).toBe("Updated");
    expect(await engine.removeRule(rule.id)).toBe(true);
    await engine.clearExecutionLogs();
    expect(runs).toHaveLength(0);
  });

  it("does not claim an in-app send without an actual sink or event transport", async () => {
    const memory = createAutomationEngine({ ruleStore: createMemoryAutomationRuleStore(), runStore: createMemoryAutomationRunStore(), initialRules: [{ ...rule, actions: [{ type: "send_notification" }] }] });
    const [execution] = await memory.processEvent({ resource: "tickets", type: "create", data: { id: 1 } } as any);
    expect(execution?.actionDetails[0]?.result?.sent).toBe(false);
  });

  it("send_notification goes through the notification engine with an audience", async () => {
    const calls: any[] = [];
    const notificationEngine = {
      notify: async (input: any) => {
        calls.push(input);
        return [{ recipient: { id: "user-1" } }, { recipient: { id: "user-2" } }];
      },
    };
    const engine = createAutomationEngine({
      ruleStore: createMemoryAutomationRuleStore(),
      runStore: createMemoryAutomationRunStore(),
      notificationEngine: notificationEngine as any,
      initialRules: [
        { ...rule, tenantId: "tenant-a", actions: [{ type: "send_notification", target: "admin" }] },
      ],
    });
    const [execution] = await engine.processEvent({
      resource: "tickets",
      type: "create",
      data: { id: 3 },
      tenantId: "tenant-a",
    } as any);
    expect(execution?.actionDetails[0]?.result?.sent).toBe(true);
    expect(execution?.actionDetails[0]?.result?.recipients).toBe(2);
    // Action target is the role audience; tenant is propagated.
    expect(calls[0].audience).toEqual({ type: "role", role: "admin" });
    expect(calls[0].tenantId).toBe("tenant-a");
  });
});
