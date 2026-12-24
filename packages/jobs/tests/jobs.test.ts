import { describe, expect, it, vi } from "vitest";
import {
  createJobs,
  createJobsPlugin,
  createJobRunner,
  createMemoryJobIdempotencyStore,
  createMemoryQueueAdapter,
  defineJob,
  nonRetryableJobError,
  type JobDispatchResult,
  type JobHandlerContext,
  type MemoryQueueScheduler,
  type QueueAdapter,
} from "../src/index.js";

/** Deterministic clock + scheduler: tests advance time, never sleep. */
function fakeClock(start = Date.parse("2026-12-24T12:00:00.000Z")) {
  let now = start;
  let nextId = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const scheduler: MemoryQueueScheduler = {
    setTimeout(callback, delayMs) {
      const id = nextId++;
      timers.set(id, { at: now + delayMs, callback });
      return id;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
  };
  return {
    now: () => now,
    scheduler,
    advance(ms: number) {
      now += ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= now)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        due[1].callback();
      }
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

describe("createJobs + memory adapter", () => {
  it("enqueues and dispatches with tenant/context propagation", async () => {
    const clock = fakeClock();
    const seen: { payload: unknown; ctx: JobHandlerContext }[] = [];
    const sendWelcome = defineJob<{ userId: string }>("send-welcome", (payload, ctx) => {
      seen.push({ payload, ctx });
    });
    const adapter = createMemoryQueueAdapter({ now: clock.now, scheduler: clock.scheduler });
    const jobs = createJobs({ adapter, jobs: [sendWelcome], now: clock.now });

    const result = await jobs.enqueue(
      sendWelcome,
      { userId: "u1" },
      { tenantId: "acme", context: { actorId: "admin-1", requestId: "req-1" } }
    );
    expect(result).toMatchObject({ name: "send-welcome", tenantId: "acme" });
    clock.advance(0);
    await adapter.drain();

    expect(seen).toHaveLength(1);
    expect(seen[0]!.payload).toEqual({ userId: "u1" });
    expect(seen[0]!.ctx).toMatchObject({
      jobId: result.id,
      name: "send-welcome",
      attempt: 1,
      maxAttempts: 3,
      tenantId: "acme",
      context: { tenantId: "acme", actorId: "admin-1", requestId: "req-1" },
    });
    expect(adapter.pending()).toBe(0);
    expect(adapter.deadLetters).toEqual([]);
  });

  it("requires an adapter — no implicit in-memory default", () => {
    expect(() => createJobs({} as any)).toThrow(/adapter is required/);
  });

  it("tenant-required enqueue without a tenant throws before the adapter", async () => {
    const clock = fakeClock();
    const handler = vi.fn();
    const job = defineJob("tenant-job", handler);
    const adapter = createMemoryQueueAdapter({ now: clock.now, scheduler: clock.scheduler });
    const jobs = createJobs({ adapter, jobs: [job] });
    await expect(jobs.enqueue(job, null)).rejects.toThrow(/requires a tenant/);
    expect(adapter.pending()).toBe(0);
    clock.advance(60_000);
    await flush();
    expect(handler).not.toHaveBeenCalled();
  });

  it("single-tenant mode stamps the bucket", async () => {
    const clock = fakeClock();
    const tenants: (string | undefined)[] = [];
    const job = defineJob("bucket-job", (_payload, ctx) => {
      tenants.push(ctx.tenantId);
    });
    const adapter = createMemoryQueueAdapter({ now: clock.now, scheduler: clock.scheduler });
    const jobs = createJobs({
      adapter,
      jobs: [job],
      tenancy: { mode: "single" },
    });
    await jobs.enqueue(job, null);
    clock.advance(0);
    await adapter.drain();
    expect(tenants).toEqual(["__single__"]);
  });

  it("delayMs and runAt hold delivery until due", async () => {
    const clock = fakeClock();
    const handler = vi.fn();
    const job = defineJob("delayed", handler, { tenant: "none" });
    const adapter = createMemoryQueueAdapter({ now: clock.now, scheduler: clock.scheduler });
    const jobs = createJobs({ adapter, jobs: [job], now: clock.now });

    await jobs.enqueue(job, null, { delayMs: 5_000 });
    await jobs.enqueue(job, null, { runAt: clock.now() + 10_000 });
    clock.advance(4_999);
    await flush();
    expect(handler).not.toHaveBeenCalled();
    clock.advance(1);
    await flush();
    expect(handler).toHaveBeenCalledTimes(1);
    clock.advance(5_000);
    await adapter.drain();
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("retries with exponential backoff, then succeeds", async () => {
    const clock = fakeClock();
    const attempts: number[] = [];
    const job = defineJob(
      "flaky",
      (_payload, ctx) => {
        attempts.push(ctx.attempt);
        if (ctx.attempt < 3) throw new Error("downstream down");
      },
      {
        tenant: "none",
        retry: { maxAttempts: 3, initialDelayMs: 1_000, backoffMultiplier: 2, jitter: "none" },
      }
    );
    const adapter = createMemoryQueueAdapter({ now: clock.now, scheduler: clock.scheduler });
    const jobs = createJobs({ adapter, jobs: [job] });

    await jobs.enqueue(job, null);
    clock.advance(0);
    await flush();
    expect(attempts).toEqual([1]);

    clock.advance(999);
    await flush();
    expect(attempts).toEqual([1]);
    clock.advance(1); // +1000 backoff
    await flush();
    expect(attempts).toEqual([1, 2]);

    clock.advance(1_999);
    await flush();
    expect(attempts).toEqual([1, 2]);
    clock.advance(1); // +2000 backoff
    await adapter.drain();
    expect(attempts).toEqual([1, 2, 3]);
    expect(adapter.deadLetters).toEqual([]);
  });

  it("dead-letters after maxAttempts and reports via onDeadLetter", async () => {
    const clock = fakeClock();
    const handler = vi.fn(() => {
      throw new Error("always fails");
    });
    const dead: JobDispatchResult[] = [];
    const job = defineJob("doomed", handler, {
      tenant: "none",
      retry: { maxAttempts: 2, initialDelayMs: 100, jitter: "none" },
    });
    const adapter = createMemoryQueueAdapter({
      now: clock.now,
      scheduler: clock.scheduler,
      onDeadLetter: (result) => {
        dead.push(result);
      },
    });
    const jobs = createJobs({ adapter, jobs: [job] });

    await jobs.enqueue(job, null);
    clock.advance(0);
    await flush();
    clock.advance(100);
    await adapter.drain();

    expect(handler).toHaveBeenCalledTimes(2);
    expect(adapter.deadLetters).toHaveLength(1);
    expect(adapter.deadLetters[0]).toMatchObject({
      status: "dead-letter",
      reason: "max-attempts",
      name: "doomed",
      attempt: 2,
      error: "always fails",
    });
    expect(dead).toHaveLength(1);
  });

  it("non-retryable handler errors dead-letter immediately", async () => {
    const clock = fakeClock();
    const handler = vi.fn(() => {
      throw nonRetryableJobError("record gone", "RECORD_GONE");
    });
    const job = defineJob("gone", handler, {
      tenant: "none",
      retry: { maxAttempts: 5, initialDelayMs: 100, jitter: "none" },
    });
    const adapter = createMemoryQueueAdapter({ now: clock.now, scheduler: clock.scheduler });
    const jobs = createJobs({ adapter, jobs: [job] });
    await jobs.enqueue(job, null);
    clock.advance(0);
    await adapter.drain();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(adapter.deadLetters[0]).toMatchObject({
      reason: "non-retryable",
      error: "record gone",
    });
  });

  it("idempotencyKey dedupes repeat enqueues per job+tenant, until TTL expiry", async () => {
    const clock = fakeClock();
    const handler = vi.fn();
    const job = defineJob("welcome", handler);
    const adapter = createMemoryQueueAdapter({
      now: clock.now,
      scheduler: clock.scheduler,
      idempotencyTtlMs: 10_000,
    });
    const jobs = createJobs({ adapter, jobs: [job] });

    const first = await jobs.enqueue(job, null, { tenantId: "acme", idempotencyKey: "w:u1" });
    const dupe = await jobs.enqueue(job, null, { tenantId: "acme", idempotencyKey: "w:u1" });
    expect(dupe).toMatchObject({ id: first.id, deduplicated: true });
    // Same key, another tenant: a different job, not a duplicate.
    const otherTenant = await jobs.enqueue(job, null, {
      tenantId: "other",
      idempotencyKey: "w:u1",
    });
    expect(otherTenant.deduplicated).toBeUndefined();

    clock.advance(0);
    await adapter.drain();
    expect(handler).toHaveBeenCalledTimes(2);

    // After the TTL the key may enqueue again.
    clock.advance(10_001);
    const again = await jobs.enqueue(job, null, { tenantId: "acme", idempotencyKey: "w:u1" });
    expect(again.deduplicated).toBeUndefined();
    clock.advance(0);
    await adapter.drain();
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it("unknown job names dead-letter without running anything", async () => {
    const clock = fakeClock();
    const adapter = createMemoryQueueAdapter({ now: clock.now, scheduler: clock.scheduler });
    const jobs = createJobs({ adapter, jobs: [] });
    await jobs.enqueue("no-such-job", { a: 1 }, { tenantId: "acme" });
    clock.advance(0);
    await adapter.drain();
    expect(adapter.deadLetters).toHaveLength(1);
    expect(adapter.deadLetters[0]).toMatchObject({
      status: "dead-letter",
      reason: "unknown-job",
      name: "no-such-job",
      tenantId: "acme",
    });
  });

  it("enqueueBatch validates every item before sending any", async () => {
    const send = vi.fn(async (envelope: any) => ({ id: envelope.id }));
    const adapter: QueueAdapter = { name: "fake", send };
    const job = defineJob("batch-job", () => {});
    const jobs = createJobs({ adapter, jobs: [job] });
    await expect(
      jobs.enqueueBatch([
        { job, payload: null, options: { tenantId: "acme" } },
        { job, payload: null }, // no tenant
      ])
    ).rejects.toThrow(/requires a tenant/);
    expect(send).not.toHaveBeenCalled();

    const results = await jobs.enqueueBatch([
      { job, payload: null, options: { tenantId: "acme" } },
      { job, payload: null, options: { tenantId: "other", delayMs: 1000 } },
    ]);
    expect(results.map((r) => r.tenantId)).toEqual(["acme", "other"]);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("stop drops scheduled jobs; drain resolves", async () => {
    const clock = fakeClock();
    const handler = vi.fn();
    const job = defineJob("later", handler, { tenant: "none" });
    const adapter = createMemoryQueueAdapter({ now: clock.now, scheduler: clock.scheduler });
    const jobs = createJobs({ adapter, jobs: [job] });
    await jobs.enqueue(job, null, { delayMs: 60_000 });
    expect(adapter.pending()).toBe(1);
    adapter.stop();
    await adapter.drain();
    clock.advance(120_000);
    await flush();
    expect(handler).not.toHaveBeenCalled();
    await expect(jobs.enqueue(job, null)).rejects.toThrow(/stopped/);
  });
});

describe("job runner dispatch semantics", () => {
  const delivery = (body: unknown, attempts?: number) => {
    const calls = { ack: 0, retry: [] as ({ delayMs?: number } | undefined)[] };
    return {
      calls,
      delivery: {
        body,
        attempts,
        ack: () => {
          calls.ack += 1;
        },
        retry: (options?: { delayMs?: number }) => {
          calls.retry.push(options);
        },
      },
    };
  };

  const envelopeFor = async (job: any, options: any = {}) => {
    const sent: any[] = [];
    const adapter: QueueAdapter = {
      name: "capture",
      send: async (envelope) => {
        sent.push(envelope);
        return { id: envelope.id };
      },
    };
    const jobs = createJobs({ adapter, jobs: [job] });
    await jobs.enqueue(job, options.payload ?? null, options.enqueue);
    return sent[0];
  };

  it("acks exactly once on success; retries exactly once on failure", async () => {
    const ok = defineJob("ok", () => {}, { tenant: "none" });
    const runner = createJobRunner({ jobs: [ok] });
    const first = delivery(await envelopeFor(ok));
    expect(await runner.dispatch(first.delivery)).toMatchObject({ status: "completed" });
    expect(first.calls).toEqual({ ack: 1, retry: [] });

    const failing = defineJob(
      "failing",
      () => {
        throw new Error("nope");
      },
      { tenant: "none", retry: { maxAttempts: 3, initialDelayMs: 500, jitter: "none" } }
    );
    const failRunner = createJobRunner({ jobs: [failing] });
    const second = delivery(await envelopeFor(failing));
    expect(await failRunner.dispatch(second.delivery)).toMatchObject({
      status: "retry",
      delayMs: 500,
      attempt: 1,
    });
    expect(second.calls).toEqual({ ack: 0, retry: [{ delayMs: 500 }] });
  });

  it("transport attempt count bounds retries (redelivered identical body)", async () => {
    const failing = defineJob(
      "failing",
      () => {
        throw new Error("nope");
      },
      { tenant: "none", retry: { maxAttempts: 3, jitter: "none" } }
    );
    const runner = createJobRunner({ jobs: [failing] });
    const body = await envelopeFor(failing); // envelope.attempt stays 1
    const last = delivery(body, 3); // transport says third delivery
    expect(await runner.dispatch(last.delivery)).toMatchObject({
      status: "dead-letter",
      reason: "max-attempts",
      attempt: 3,
    });
    expect(last.calls.ack).toBe(1);
  });

  it("malformed envelopes and unstamped tenant-required jobs dead-letter", async () => {
    const handler = vi.fn();
    const required = defineJob("required", handler);
    const runner = createJobRunner({ jobs: [required] });

    const malformed = delivery({ hello: "world" });
    expect(await runner.dispatch(malformed.delivery)).toMatchObject({
      status: "dead-letter",
      reason: "invalid-envelope",
    });
    expect(malformed.calls.ack).toBe(1);

    // Producer defined it tenant:optional (unstamped); consumer requires
    // a tenant. Fail closed: handler must not run.
    const producerView = defineJob("required", undefined as any, { tenant: "optional" });
    const unstamped = delivery(await envelopeFor(producerView));
    expect(await runner.dispatch(unstamped.delivery)).toMatchObject({
      status: "dead-letter",
      reason: "tenant-required",
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("dispatch-side idempotency store acks duplicates; retry releases the claim", async () => {
    const clock = fakeClock();
    let failuresLeft = 1;
    const handler = vi.fn(() => {
      if (failuresLeft-- > 0) throw new Error("first try fails");
    });
    const job = defineJob("once", handler, {
      tenant: "none",
      retry: { maxAttempts: 3, initialDelayMs: 100, jitter: "none" },
    });
    const runner = createJobRunner({
      jobs: [job],
      idempotencyStore: createMemoryJobIdempotencyStore({ now: clock.now }),
    });
    const body = await envelopeFor(job, { enqueue: { idempotencyKey: "k1" } });

    const first = delivery(body);
    expect(await runner.dispatch(first.delivery)).toMatchObject({ status: "retry" });
    // Claim was released, so the retry actually runs (and succeeds).
    const retry = delivery({ ...body, attempt: 2 });
    expect(await runner.dispatch(retry.delivery)).toMatchObject({ status: "completed" });
    // A further duplicate delivery is acked without running.
    const dupe = delivery({ ...body, attempt: 3 });
    expect(await runner.dispatch(dupe.delivery)).toMatchObject({ status: "duplicate" });
    expect(dupe.calls.ack).toBe(1);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("dispatchBatch returns per-message outcomes", async () => {
    const ok = defineJob("ok", () => {}, { tenant: "none" });
    const runner = createJobRunner({ jobs: [ok] });
    const results = await runner.dispatchBatch([
      delivery(await envelopeFor(ok)).delivery,
      delivery({ nope: true }).delivery,
      delivery(await envelopeFor(defineJob("ghost", () => {}, { tenant: "none" }))).delivery,
    ]);
    expect(results.map((r) => r.status)).toEqual(["completed", "dead-letter", "dead-letter"]);
    expect(results.map((r) => r.reason)).toEqual([undefined, "invalid-envelope", "unknown-job"]);
  });
});

describe("createJobsPlugin", () => {
  it("is a routeless plugin that is also the enqueue client", async () => {
    const clock = fakeClock();
    const handler = vi.fn();
    const job = defineJob("plugin-job", handler, { tenant: "none" });
    const adapter = createMemoryQueueAdapter({ now: clock.now, scheduler: clock.scheduler });
    const plugin = createJobsPlugin({ adapter, jobs: [job] });
    expect(plugin).toMatchObject({ name: "jobs", apiVersion: 1, capabilities: {} });
    plugin.register({} as any); // undeclared runtime: warn-only, no throw
    await plugin.enqueue(job, null);
    clock.advance(0);
    await adapter.drain();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("memory adapter under memoryStores:throw refuses at registration", () => {
    const job = defineJob("guarded", () => {}, { tenant: "none" });
    const plugin = createJobsPlugin({
      adapter: createMemoryQueueAdapter(),
      jobs: [job],
    });
    expect(() =>
      plugin.register({ runtime: "workers", state: { memoryStores: "throw" } } as any)
    ).toThrow(/jobs\.queue/);
    // Declared single process is the memory adapter's home: silent.
    expect(() => plugin.register({ runtime: "node-single" } as any)).not.toThrow();
  });
});

describe("runner options wiring (P1)", () => {
  it("createJobs onDeadLetter reaches the memory consumer", async () => {
    const clock = fakeClock();
    const dead: JobDispatchResult[] = [];
    const job = defineJob("doomed", () => { throw new Error("boom"); }, {
      tenant: "none", retry: { maxAttempts: 1, jitter: "none" },
    });
    const adapter = createMemoryQueueAdapter({ now: clock.now, scheduler: clock.scheduler });
    const jobs = createJobs({
      adapter, jobs: [job],
      onDeadLetter: (result) => { dead.push(result); },
    });
    await jobs.enqueue(job, null);
    clock.advance(0);
    await adapter.drain();
    expect(dead).toHaveLength(1);
    expect(dead[0]).toMatchObject({ status: "dead-letter", name: "doomed" });
    expect(adapter.deadLetters).toHaveLength(1);
  });

  it("createJobs idempotencyStore dedupes at dispatch in the memory consumer", async () => {
    const clock = fakeClock();
    const handler = vi.fn();
    const job = defineJob("once", handler, { tenant: "none" });
    const adapter = createMemoryQueueAdapter({
      now: clock.now, scheduler: clock.scheduler, idempotencyTtlMs: 1_000,
    });
    const jobs = createJobs({
      adapter, jobs: [job],
      idempotencyStore: createMemoryJobIdempotencyStore({ now: clock.now }),
    });
    await jobs.enqueue(job, null, { idempotencyKey: "k1" });
    clock.advance(0);
    await adapter.drain();
    expect(handler).toHaveBeenCalledTimes(1);
    // Adapter enqueue-dedupe expires; the runner store still holds the
    // claim, so the redelivery acks as duplicate without re-running.
    clock.advance(1_001);
    await jobs.enqueue(job, null, { idempotencyKey: "k1" });
    clock.advance(0);
    await adapter.drain();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("createJobs unknownJob:retry reaches the memory consumer", async () => {
    const clock = fakeClock();
    const adapter = createMemoryQueueAdapter({ now: clock.now, scheduler: clock.scheduler });
    const jobs = createJobs({ adapter, jobs: [], unknownJob: "retry" });
    await jobs.enqueue("ghost", null, { tenantId: "acme" });
    clock.advance(0);
    await flush();
    // Retrying, not dead-lettered on first delivery.
    expect(adapter.deadLetters).toHaveLength(0);
    expect(adapter.pending()).toBe(1);
    adapter.stop();
  });

  it("adapter and createJobs dead-letter callbacks compose", async () => {
    const clock = fakeClock();
    const seen: string[] = [];
    const job = defineJob("doomed", () => { throw new Error("boom"); }, {
      tenant: "none", retry: { maxAttempts: 1, jitter: "none" },
    });
    const adapter = createMemoryQueueAdapter({
      now: clock.now, scheduler: clock.scheduler,
      onDeadLetter: () => { seen.push("adapter"); },
    });
    const jobs = createJobs({
      adapter, jobs: [job],
      onDeadLetter: () => { seen.push("createJobs"); },
    });
    await jobs.enqueue(job, null);
    clock.advance(0);
    await adapter.drain();
    expect(seen).toEqual(["adapter", "createJobs"]);
  });

  it("conflicting single-value tuning on adapter and createJobs throws", () => {
    const adapter = createMemoryQueueAdapter({
      idempotencyStore: createMemoryJobIdempotencyStore(),
    });
    expect(() => createJobs({
      adapter, jobs: [],
      idempotencyStore: createMemoryJobIdempotencyStore(),
    })).toThrow(/set it in one place/);
    expect(() => createJobs({
      adapter: createMemoryQueueAdapter({ unknownJob: "retry" }),
      jobs: [], unknownJob: "dead-letter",
    })).toThrow(/unknownJob/);
  });

  it("unknown or invalid options fail loud instead of silently no-oping", () => {
    const adapter = createMemoryQueueAdapter();
    expect(() => createJobs({ adapter, jobs: [], onDeadletter: () => {} } as any))
      .toThrow(/unknown option "onDeadletter"/);
    expect(() => createMemoryQueueAdapter({ concurency: 2 } as any))
      .toThrow(/unknown option "concurency"/);
    expect(() => createJobRunner({ jobs: [], unknownJobs: "retry" } as any))
      .toThrow(/unknown option "unknownJobs"/);
    expect(() => createJobs({ adapter, jobs: [], unknownJob: "explode" } as any))
      .toThrow(/unknownJob must be/);
    expect(() => createJobs({ adapter, jobs: [], registry: {} } as any))
      .toThrow(/either registry or jobs/);
  });

  it("bindRegistry-only adapter plus runner options throws instead of dropping them", () => {
    const bindOnly: QueueAdapter & { bindRegistry: (r: any) => void } = {
      name: "bind-only",
      send: async (envelope) => ({ id: envelope.id }),
      bindRegistry: () => {},
    };
    expect(() => createJobs({
      adapter: bindOnly, jobs: [], onDeadLetter: () => {},
    })).toThrow(/cannot receive runner options/);
    // Without tuning it binds as before.
    expect(() => createJobs({ adapter: bindOnly, jobs: [] })).not.toThrow();
  });
});
