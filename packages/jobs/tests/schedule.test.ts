import { describe, expect, it, vi } from "vitest";
import {
  createMemoryDeadLetterStore,
  defineSchedule,
  nextCronRun,
  runSchedules,
  scheduleSlotKey,
} from "../src/index.js";
import type { Jobs } from "@honocube/contracts";

describe("defineSchedule / cron helper", () => {
  it("nextCronRun: daily, step, weekday, dom/dow OR semantics", () => {
    expect(nextCronRun("0 3 * * *", new Date("2026-12-27T04:00:00Z")).toISOString())
      .toBe("2026-12-28T03:00:00.000Z");
    expect(nextCronRun("*/15 * * * *", new Date("2026-12-27T04:07:00Z")).toISOString())
      .toBe("2026-12-27T04:15:00.000Z");
    // 2026-12-27 is a Sunday; next Monday 09:00
    expect(nextCronRun("0 9 * * 1", new Date("2026-12-27T10:00:00Z")).toISOString())
      .toBe("2026-12-28T09:00:00.000Z");
    // both dom+dow restricted -> OR: 1st of month OR Monday
    expect(nextCronRun("0 0 1 * 1", new Date("2026-12-27T10:00:00Z")).toISOString())
      .toBe("2026-12-28T00:00:00.000Z");
    expect(() => nextCronRun("61 * * * *")).toThrow(/out of range/);
    expect(() => defineSchedule({ name: "x", cron: "* * *", job: "j", payload: {} }))
      .toThrow(/5 fields/);
  });

  it("runSchedules enqueues only due schedules with slot idempotency key", async () => {
    const enqueue = vi.fn(async (job: any, _p: any, _o: any) => ({ id: "1", name: String(job) }));
    const jobs = { enqueue } as unknown as Jobs;
    const nightly = defineSchedule({
      name: "nightly",
      cron: "0 3 * * *",
      job: "cleanup",
      payload: (slot) => ({ slot: slot.toISOString() }),
    });
    const hourly = defineSchedule({
      name: "hourly",
      cron: "0 * * * *",
      job: "rollup",
      payload: {},
      tenantId: "t1",
    });
    const results = await runSchedules(jobs, [nightly, hourly], new Date("2026-12-27T03:00:30Z"));
    expect(Object.keys(results).sort()).toEqual(["hourly", "nightly"]);
    expect(enqueue).toHaveBeenCalledWith(
      "cleanup",
      { slot: "2026-12-27T03:00:00.000Z" },
      expect.objectContaining({
        idempotencyKey: "schedule:nightly:2026-12-27T03:00:00.000Z",
      })
    );
    expect(scheduleSlotKey("nightly", new Date("2026-12-27T03:00:45Z")))
      .toBe("schedule:nightly:2026-12-27T03:00:00.000Z");
    const none = await runSchedules(jobs, [nightly], new Date("2026-12-27T04:00:00Z"));
    expect(none).toEqual({});
  });

  it("memory dead-letter store collects, filters, caps, clears", () => {
    const store = createMemoryDeadLetterStore({ maxEntries: 2 });
    store.onDeadLetter({ status: "dead-letter", attempt: 3, name: "a", tenantId: "t1", reason: "max-attempts" } as any);
    store.onDeadLetter({ status: "dead-letter", attempt: 1, name: "b", tenantId: "t2" } as any);
    store.onDeadLetter({ status: "dead-letter", attempt: 1, name: "c", tenantId: "t1" } as any);
    expect(store.size).toBe(2);
    expect(store.list({ tenantId: "t1" }).map((e) => e.name)).toEqual(["c"]);
    expect(store.list()[0]!.deadLetteredAt).toBeTruthy();
    expect(store.clear({ tenantId: "t2" })).toBe(1);
    expect(store.size).toBe(1);
  });
});
