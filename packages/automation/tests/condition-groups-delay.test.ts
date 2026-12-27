import { describe, it, expect, vi } from "vitest";
import {
  createAutomationEngine,
  createMemoryAutomationRuleStore,
  createMemoryAutomationRunStore,
} from "../src/plugin.js";
import { createAutomationActionJob } from "../src/jobs.js";
import type { AutomationRule, Jobs } from "@honocube/contracts";

const baseRule: AutomationRule = {
  id: "r1",
  name: "Paid big or VIP",
  enabled: true,
  resource: "orders",
  event: "create",
  tenantId: "t1",
  conditionGroups: [
    {
      matchAll: true,
      conditions: [
        { field: "status", operator: "equals", value: "paid" },
        { field: "total", operator: "greater_than", value: 100 },
      ],
    },
    { conditions: [{ field: "vip", operator: "equals", value: true }] },
  ],
  conditionGroupsMatchAll: false, // OR between groups
  actions: [{ type: "log_activity", value: "hit {{id}}" }],
};

const event = (data: any) => ({
  id: "evt-1",
  type: "create",
  resource: "orders",
  data,
  tenantId: "t1",
  timestamp: Date.now(),
});

function engineWith(rule: AutomationRule, jobs?: Jobs) {
  return createAutomationEngine({
    ruleStore: createMemoryAutomationRuleStore(),
    runStore: createMemoryAutomationRunStore(),
    initialRules: [rule],
    jobs,
  });
}

describe("automation condition groups + delayed actions", () => {
  it("(A AND B) OR C matching", async () => {
    const engine = engineWith(baseRule);
    expect(await engine.processEvent(event({ id: 1, status: "paid", total: 150 }))).toHaveLength(1);
    expect(await engine.processEvent(event({ id: 2, status: "paid", total: 50 }))).toHaveLength(0);
    expect(await engine.processEvent(event({ id: 3, status: "open", total: 1, vip: true }))).toHaveLength(1);
    // other tenant never fires
    expect(
      await engine.processEvent({ ...event({ id: 4, vip: true }), tenantId: "t2" })
    ).toHaveLength(0);
  });

  it("delayed action enqueues through jobs with idempotency key, does not run inline", async () => {
    const enqueue = vi.fn(async () => ({ id: "job-1", name: "automation.action", runAt: "x" }));
    const jobs = { enqueue } as unknown as Jobs;
    const rule: AutomationRule = {
      ...baseRule,
      conditionGroups: undefined,
      actions: [{ type: "log_activity", value: "later", delayMs: 60_000 }],
    };
    const engine = engineWith(rule, jobs);
    const [result] = await engine.processEvent(event({ id: 9 }));
    expect(result!.status).toBe("success");
    expect(result!.actionDetails[0]!.result).toMatchObject({ scheduled: true, jobId: "job-1" });
    expect(enqueue).toHaveBeenCalledWith(
      "automation.action",
      expect.objectContaining({ ruleId: "r1", tenantId: "t1" }),
      expect.objectContaining({
        tenantId: "t1",
        delayMs: 60_000,
        idempotencyKey: "automation:r1:evt-1:0",
      })
    );
  });

  it("delayed action without jobs fails honestly, never runs immediately", async () => {
    const rule: AutomationRule = {
      ...baseRule,
      conditionGroups: undefined,
      actions: [{ type: "log_activity", value: "later", delayMs: 60_000 }],
    };
    const [result] = await engineWith(rule).processEvent(event({ id: 9 }));
    expect(result!.status).toBe("failure");
    expect(result!.actionDetails[0]!.error).toContain("needs a jobs client");
  });

  it("executeDelayedAction re-checks rule enabled + tenant; job handler wraps it", async () => {
    const engine = engineWith(baseRule);
    const payload = {
      ruleId: "r1",
      action: { type: "log_activity" as const, value: "due {{id}}" },
      event: event({ id: 5 }),
      record: { id: 5 },
      tenantId: "t1",
    };
    const ok = await engine.executeDelayedAction(payload);
    expect(ok.status).toBe("success");
    const wrongTenant = await engine.executeDelayedAction({ ...payload, tenantId: "t2" });
    expect(wrongTenant.status).toBe("failure");

    const job = createAutomationActionJob({ engine });
    expect(job.name).toBe("automation.action");
    await job.handler!(payload, {} as any);
    await expect(
      job.handler!({ ...payload, ruleId: "gone" }, {} as any)
    ).rejects.toThrow(/no longer exists/);
  });

  it("rejects delayMs+runAt together at registration", async () => {
    const engine = engineWith(baseRule);
    await expect(
      engine.addRule({
        ...baseRule,
        id: "r2",
        actions: [{ type: "log_activity", delayMs: 1, runAt: new Date().toISOString() }],
      })
    ).rejects.toThrow(/not both/);
  });
});
