import { describe, it, expect, vi } from "vitest";
import {
  createJobEnvelope,
  isJobError,
  jobRetryDelayMs,
  resolveJobRetryPolicy,
  type JobHandlerContext,
  type Jobs,
  type OutboxRecord,
} from "@honocube/contracts";
import { createWebhookPlugin } from "../src/plugin.js";
import {
  createMemoryDeliveryStore,
  createMemoryOutboxStore,
  createMemoryWebhookEndpointStore,
} from "../src/store.js";
import {
  createWebhookDeliveryJob,
  enqueueWebhookDelivery,
  isRetryableWebhookFailure,
  recoverStuckWebhookDeliveries,
  webhookDeliveryRetryPolicy,
  WEBHOOK_DELIVERY_JOB_NAME,
} from "../src/jobs.js";
import { calculateRetryBackoff } from "../src/pipeline.js";

const record = (overrides: Partial<OutboxRecord> = {}): OutboxRecord => ({
  id: "ob_1",
  resource: "orders",
  recordId: 7,
  event: "create",
  payload: { id: 7, total: 10 },
  tenantId: "acme",
  status: "pending",
  attempts: 0,
  createdAt: new Date().toISOString(),
  ...overrides,
});

const stores = async () => {
  const endpointStore = createMemoryWebhookEndpointStore();
  await endpointStore.register({
    id: "ep1",
    url: "https://hooks.test/a",
    secret: "whsec_test",
    events: ["orders.*"],
    enabled: true,
    tenantId: "acme",
  });
  return {
    endpointStore,
    outboxStore: createMemoryOutboxStore(),
    deliveryStore: createMemoryDeliveryStore(),
  };
};

/** Fake Jobs client: captures enqueue and builds the real envelope. */
const fakeJobs = () => {
  const calls: { job: any; payload: any; options: any }[] = [];
  const jobs = {
    enqueue: vi.fn(async (job: any, payload: any, options: any) => {
      calls.push({ job, payload, options });
      const { envelope } = createJobEnvelope(job, payload, options);
      return { id: envelope.id, name: envelope.name, tenantId: envelope.tenantId };
    }),
  } as unknown as Jobs;
  return { jobs, calls };
};

const handlerCtx = (overrides: Partial<JobHandlerContext> = {}): JobHandlerContext => ({
  jobId: "job-1",
  name: WEBHOOK_DELIVERY_JOB_NAME,
  attempt: 1,
  maxAttempts: 3,
  tenantId: "acme",
  context: { tenantId: "acme" },
  idempotencyKey: `${WEBHOOK_DELIVERY_JOB_NAME}:ob_1`,
  enqueuedAt: new Date().toISOString(),
  ...overrides,
});

describe("webhooks on jobs — opt-in enqueue (Issue 3)", () => {
  it("enqueues instead of delivering inline, with tenant + idempotency + mapped retry", async () => {
    const s = await stores();
    const fetchFn = vi.fn(async () => new Response("ok"));
    const { jobs, calls } = fakeJobs();
    const plugin = createWebhookPlugin({
      ...s,
      jobs,
      fetchFn: fetchFn as any,
      mode: "sync",
      maxAttempts: 5,
      retryBackoffMs: 2000,
    });
    await s.outboxStore.record(record());

    await plugin.afterCommit!(record(), undefined as any);

    expect(fetchFn).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    const { job, payload, options } = calls[0];
    expect(job.name).toBe(WEBHOOK_DELIVERY_JOB_NAME);
    expect(job.handler).toBeUndefined(); // producer-side definition
    expect(payload.record.id).toBe("ob_1");
    expect(options.tenantId).toBe("acme");
    expect(options.idempotencyKey).toBe("webhooks.deliver:ob_1");
    expect(options.context.tenantId).toBe("acme");
    expect(options.context.metadata).toMatchObject({ resource: "orders", event: "create" });

    // The envelope a real transport would carry:
    const { envelope } = createJobEnvelope(job, payload, options);
    expect(envelope.tenantId).toBe("acme");
    expect(envelope.idempotencyKey).toBe("webhooks.deliver:ob_1");
    expect(envelope.retry).toEqual({
      maxAttempts: 5,
      initialDelayMs: 2000,
      maxDelayMs: 3_600_000,
      backoffMultiplier: 2,
      jitter: "none",
    });
    expect(envelope.maxAttempts).toBe(5);
  });

  it("does not enqueue an unstamped record in multi mode (delivers to nobody, as inline)", async () => {
    const s = await stores();
    const { jobs, calls } = fakeJobs();
    const plugin = createWebhookPlugin({ ...s, jobs, mode: "sync" });
    await plugin.afterCommit!(record({ tenantId: null }), undefined as any);
    expect(calls).toHaveLength(0);
    expect(await enqueueWebhookDelivery(jobs, record({ tenantId: null }))).toBeUndefined();
  });

  it("enqueue failure does NOT fall back inline (ambiguous: the job may have landed)", async () => {
    const s = await stores();
    await s.outboxStore.record(record());
    const fetchFn = vi.fn(async () => new Response("ok"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const jobs = {
      enqueue: vi.fn(async () => {
        throw new Error("queue unavailable");
      }),
    } as unknown as Jobs;
    const plugin = createWebhookPlugin({ ...s, jobs, fetchFn: fetchFn as any, mode: "sync" });

    await plugin.afterCommit!(record(), undefined as any);

    // No inline delivery: that was the double-delivery path. The
    // record stays processing for recoverStuckWebhookDeliveries.
    expect(fetchFn).not.toHaveBeenCalled();
    expect(await s.deliveryStore.list({ tenantId: "acme" })).toHaveLength(0);
    expect(s.outboxStore.entries[0].status).toBe("processing");
    expect(await s.outboxStore.listDue!()).toHaveLength(0);
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("rejects a jobs option that is not a jobs client", async () => {
    const s = await stores();
    expect(() => createWebhookPlugin({ ...s, jobs: {} as any })).toThrow(/jobs must be/);
  });

  it("no-queue regression: inline delivery still happens after commit", async () => {
    const s = await stores();
    const fetchFn = vi.fn(async () => new Response("ok"));
    const plugin = createWebhookPlugin({ ...s, fetchFn: fetchFn as any, mode: "sync" });
    await plugin.afterCommit!(record(), undefined as any);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const deliveries = await s.deliveryStore.list({ tenantId: "acme" });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].statusCode).toBe(200);
  });
});

describe("webhooks.deliver handler", () => {
  it("executes delivery, records it, and stamps the job attempt", async () => {
    const s = await stores();
    await s.outboxStore.record(record());
    const fetchFn = vi.fn(async () => new Response("ok"));
    const job = createWebhookDeliveryJob({ ...s, fetchFn: fetchFn as any });

    await job.handler!({ record: record() }, handlerCtx({ attempt: 2 }));

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const deliveries = await s.deliveryStore.list({ tenantId: "acme" });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].attempt).toBe(2);
    expect(s.outboxStore.entries[0].status).toBe("delivered");
    expect(s.outboxStore.entries[0].attempts).toBe(2);
  });

  it("maps 5xx to a retryable failure and keeps the outbox row processing (poll cannot race the queue retry)", async () => {
    const s = await stores();
    await s.outboxStore.record(record());
    const fetchFn = vi.fn(async () => new Response("boom", { status: 503 }));
    const job = createWebhookDeliveryJob({ ...s, fetchFn: fetchFn as any });

    const error = await job.handler!({ record: record() }, handlerCtx()).catch((e) => e);
    expect(isJobError(error)).toBe(true);
    expect(error.retryable).toBe(true);
    expect(s.outboxStore.entries[0].status).toBe("processing");
    expect(s.outboxStore.entries[0].nextRetryAt).toBeTruthy();
    expect(await s.outboxStore.listDue!()).toHaveLength(0);
  });

  it("maps other 4xx to non-retryable and fails the outbox row immediately", async () => {
    const s = await stores();
    await s.outboxStore.record(record());
    const fetchFn = vi.fn(async () => new Response("bad", { status: 400 }));
    const job = createWebhookDeliveryJob({ ...s, fetchFn: fetchFn as any });

    const error = await job.handler!({ record: record() }, handlerCtx()).catch((e) => e);
    expect(isJobError(error)).toBe(true);
    expect(error.retryable).toBe(false);
    expect(s.outboxStore.entries[0].status).toBe("failed");
    expect(s.outboxStore.entries[0].nextRetryAt).toBeNull();
  });

  it("maps a blocked outbound URL to non-retryable without fetching", async () => {
    const endpointStore = createMemoryWebhookEndpointStore();
    await endpointStore.register({
      id: "ep-private",
      url: "https://127.0.0.1/hook",
      secret: "whsec_test",
      events: ["*"],
      enabled: true,
      tenantId: "acme",
    });
    const fetchFn = vi.fn(async () => new Response("ok"));
    const job = createWebhookDeliveryJob({
      endpointStore,
      deliveryStore: createMemoryDeliveryStore(),
      fetchFn: fetchFn as any,
    });

    const error = await job.handler!({ record: record() }, handlerCtx()).catch((e) => e);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(isJobError(error)).toBe(true);
    expect(error.retryable).toBe(false);
  });

  it("fails closed on tenant mismatch between payload and envelope", async () => {
    const s = await stores();
    const fetchFn = vi.fn(async () => new Response("ok"));
    const job = createWebhookDeliveryJob({ ...s, fetchFn: fetchFn as any });

    const error = await job
      .handler!({ record: record({ tenantId: "other" }) }, handlerCtx())
      .catch((e) => e);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(isJobError(error)).toBe(true);
    expect(error.retryable).toBe(false);
    expect(error.code).toBe("WEBHOOK_DELIVERY_TENANT_MISMATCH");
  });

  it("classifies retryable failures", () => {
    expect(isRetryableWebhookFailure({ statusCode: 500 })).toBe(true);
    expect(isRetryableWebhookFailure({ statusCode: 429 })).toBe(true);
    expect(isRetryableWebhookFailure({ statusCode: 408 })).toBe(true);
    expect(isRetryableWebhookFailure({ statusCode: 404 })).toBe(false);
    expect(isRetryableWebhookFailure({ statusCode: 302 })).toBe(false);
    expect(isRetryableWebhookFailure({ statusCode: null, error: "DNS failed" })).toBe(true);
    expect(
      isRetryableWebhookFailure({
        statusCode: null,
        error: "Blocked outbound webhook URL (private): x",
      })
    ).toBe(false);
  });

  it("retry policy maps the existing backoff curve exactly", () => {
    const policy = resolveJobRetryPolicy(
      webhookDeliveryRetryPolicy({ maxAttempts: 5, retryBackoffMs: 1000 })
    );
    for (const attempt of [1, 2, 3, 4, 12, 13]) {
      expect(jobRetryDelayMs(policy, attempt)).toBe(calculateRetryBackoff(attempt, 1000));
    }
  });
});

describe("webhooks jobs mode — single delivery path (P1)", () => {
  it("claims the record processing before enqueue, so the poll never sees it", async () => {
    const s = await stores();
    await s.outboxStore.record(record());
    let statusAtEnqueue: string | undefined;
    const jobs = {
      enqueue: vi.fn(async () => {
        statusAtEnqueue = s.outboxStore.entries[0].status;
        return { id: "j1", name: WEBHOOK_DELIVERY_JOB_NAME, tenantId: "acme" };
      }),
    } as unknown as Jobs;
    const plugin = createWebhookPlugin({ ...s, jobs, mode: "sync" });

    await plugin.afterCommit!(record(), undefined as any);

    expect(statusAtEnqueue).toBe("processing");
    expect(s.outboxStore.entries[0].status).toBe("processing");
    expect(await s.outboxStore.listDue!()).toHaveLength(0);
  });

  it("jobs mode requires an outboxStore that can claim atomically (claimPending)", async () => {
    const s = await stores();
    const { jobs } = fakeJobs();
    const bareStore = { record: (e: any) => e } as any;
    expect(() =>
      createWebhookPlugin({ ...s, outboxStore: bareStore, jobs })
    ).toThrow(/claimPending/);
    // updateStatus alone is the old unconditional claim — not enough.
    const unconditional = {
      record: (e: any) => e,
      updateStatus: async () => undefined,
    } as any;
    expect(() =>
      createWebhookPlugin({ ...s, outboxStore: unconditional, jobs })
    ).toThrow(/claimPending/);
  });

  it("pre-enqueue claim loses to the poll: no enqueue, no resurrection, no attempt rewind", async () => {
    // Between commit and claim the poll already moved the record:
    // delivered, failed, or claimed processing with attempts spent.
    // The stale pending snapshot must not overwrite any of them.
    for (const moved of [
      { status: "delivered", attempts: 1 },
      { status: "failed", attempts: 3 },
      { status: "processing", attempts: 2 },
    ] as const) {
      const s = await stores();
      await s.outboxStore.record(record({ ...moved }));
      const { jobs, calls } = fakeJobs();
      const plugin = createWebhookPlugin({ ...s, jobs, mode: "sync" });

      await plugin.afterCommit!(record(), undefined as any);

      expect(calls).toHaveLength(0);
      expect(s.outboxStore.entries[0].status).toBe(moved.status);
      expect(s.outboxStore.entries[0].attempts).toBe(moved.attempts);
    }
  });

  it("claimPending is pending-only and leaves attempts untouched", async () => {
    const s = await stores();
    await s.outboxStore.record(record({ attempts: 2, nextRetryAt: "2999-01-01T00:00:00.000Z" }));
    expect(await s.outboxStore.claimPending!("ob_1")).toBe(true);
    expect(s.outboxStore.entries[0].status).toBe("processing");
    expect(s.outboxStore.entries[0].attempts).toBe(2);
    expect(s.outboxStore.entries[0].nextRetryAt).toBeNull();
    expect(await s.outboxStore.claimPending!("ob_1")).toBe(false);
    expect(await s.outboxStore.claimPending!("missing")).toBe(false);
  });

  it("duplicate queue delivery of the same attempt delivers once; terminal redelivery acks", async () => {
    const s = await stores();
    await s.outboxStore.record(record({ status: "processing" }));
    const fetchFn = vi.fn(async () => new Response("ok"));
    const job = createWebhookDeliveryJob({ ...s, fetchFn: fetchFn as any });

    await job.handler!({ record: record() }, handlerCtx({ attempt: 1 }));
    // Same attempt redelivered (transport duplicate): claim gate acks it.
    await job.handler!({ record: record() }, handlerCtx({ attempt: 1 }));
    // Later attempt after terminal delivered: also a no-op.
    await job.handler!({ record: record() }, handlerCtx({ attempt: 2 }));

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(await s.deliveryStore.list({ tenantId: "acme" })).toHaveLength(1);
    expect(s.outboxStore.entries[0].status).toBe("delivered");
  });

  it("retry attempt after a retryable failure claims and delivers", async () => {
    const s = await stores();
    await s.outboxStore.record(record({ status: "processing" }));
    let calls = 0;
    const fetchFn = vi.fn(async () =>
      ++calls === 1 ? new Response("boom", { status: 503 }) : new Response("ok")
    );
    const job = createWebhookDeliveryJob({ ...s, fetchFn: fetchFn as any });

    await expect(job.handler!({ record: record() }, handlerCtx({ attempt: 1 })))
      .rejects.toMatchObject({ retryable: true });
    expect(s.outboxStore.entries[0].status).toBe("processing");
    await job.handler!({ record: record() }, handlerCtx({ attempt: 2 }));
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(s.outboxStore.entries[0].status).toBe("delivered");
    expect(s.outboxStore.entries[0].attempts).toBe(2);
  });

  it("no matching endpoint is terminal in jobs mode, not stuck processing", async () => {
    const s = await stores();
    await s.outboxStore.record(record({ status: "processing", resource: "invoices" }));
    const fetchFn = vi.fn(async () => new Response("ok"));
    const job = createWebhookDeliveryJob({ ...s, fetchFn: fetchFn as any });

    await job.handler!({ record: record({ resource: "invoices" }) }, handlerCtx());
    expect(fetchFn).not.toHaveBeenCalled();
    expect(s.outboxStore.entries[0].status).toBe("delivered");
  });

  it("handler dead-letters a record the store no longer has", async () => {
    const s = await stores();
    const fetchFn = vi.fn(async () => new Response("ok"));
    const job = createWebhookDeliveryJob({ ...s, fetchFn: fetchFn as any });
    const error = await job.handler!({ record: record() }, handlerCtx()).catch((e) => e);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(error).toMatchObject({ retryable: false, code: "WEBHOOK_DELIVERY_RECORD_GONE" });
  });

  it("recoverStuckWebhookDeliveries re-enqueues stuck processing records only", async () => {
    const s = await stores();
    const now = Date.now();
    await s.outboxStore.record(record({
      id: "stuck", status: "processing", attempts: 2,
      createdAt: new Date(now - 60 * 60 * 1000).toISOString(),
      updatedAt: new Date(now - 60 * 60 * 1000).toISOString(),
    }));
    await s.outboxStore.record(record({
      id: "fresh", status: "processing", attempts: 1,
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    }));
    await s.outboxStore.record(record({ id: "done", status: "delivered", attempts: 1 }));
    const { jobs, calls } = fakeJobs();

    const recovered = await recoverStuckWebhookDeliveries({
      jobs, outboxStore: s.outboxStore, now: () => now,
    });

    expect(recovered).toEqual(["stuck"]);
    expect(calls).toHaveLength(1);
    expect(calls[0].options.idempotencyKey).toBe("webhooks.deliver:stuck");
    // Attempt claim reset so the fresh job's attempt 1 can claim it.
    expect(s.outboxStore.entries.find((e) => e.id === "stuck")!.attempts).toBe(0);
    expect(s.outboxStore.entries.find((e) => e.id === "fresh")!.attempts).toBe(1);
  });

  it("recovery reset loses races: newer queue claim or terminal state skips re-enqueue", async () => {
    const now = Date.now();
    const stuckAt = new Date(now - 60 * 60 * 1000).toISOString();
    for (const moved of [
      { status: "processing", attempts: 3 }, // queue retry claimed attempt 3
      { status: "delivered", attempts: 2 }, // delivered after the read
      { status: "processing", attempts: 0 }, // another recovery reset it
    ] as const) {
      const s = await stores();
      await s.outboxStore.record(record({
        id: "stuck", status: "processing", attempts: 2,
        createdAt: stuckAt, updatedAt: stuckAt,
      }));
      // Read returns the stuck snapshot; the record then moves
      // before recovery's reset lands.
      const racingStore = {
        ...s.outboxStore,
        listByStatus: async (status: any, limit?: number) => {
          const rows = (await s.outboxStore.listByStatus!(status, limit)).map(
            (r) => ({ ...r })
          );
          Object.assign(s.outboxStore.entries[0], moved);
          return rows;
        },
      };
      const { jobs, calls } = fakeJobs();

      const recovered = await recoverStuckWebhookDeliveries({
        jobs, outboxStore: racingStore as any, now: () => now,
      });

      expect(recovered).toEqual([]);
      expect(calls).toHaveLength(0);
      expect(s.outboxStore.entries[0].status).toBe(moved.status);
      expect(s.outboxStore.entries[0].attempts).toBe(moved.attempts);
    }
  });

  it("recovery requires a conditional resetClaim, not updateStatus", async () => {
    const { jobs } = fakeJobs();
    await expect(
      recoverStuckWebhookDeliveries({
        jobs,
        outboxStore: {
          listByStatus: async () => [],
          updateStatus: async () => undefined,
        } as any,
      })
    ).rejects.toThrow(/resetClaim/);
  });

  it("ambiguous enqueue (landed, then threw) delivers exactly once via the handler", async () => {
    const s = await stores();
    await s.outboxStore.record(record());
    const fetchFn = vi.fn(async () => new Response("ok"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // The enqueue lands in the queue, then the producer call throws.
    const queued: any[] = [];
    const jobs = {
      enqueue: vi.fn(async (_job: any, payload: any, _options: any) => {
        queued.push(payload);
        throw new Error("connection reset after send");
      }),
    } as unknown as Jobs;
    const plugin = createWebhookPlugin({ ...s, jobs, fetchFn: fetchFn as any, mode: "sync" });
    await plugin.afterCommit!(record(), undefined as any);
    expect(fetchFn).not.toHaveBeenCalled(); // no inline fallback
    expect(queued).toHaveLength(1);

    const job = createWebhookDeliveryJob({ ...s, fetchFn: fetchFn as any });
    await job.handler!(queued[0], handlerCtx({ attempt: 1 }));
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(s.outboxStore.entries[0].status).toBe("delivered");
    consoleError.mockRestore();
  });
});
