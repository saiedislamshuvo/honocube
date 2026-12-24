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

  it("falls back to inline delivery when enqueue fails (mutation already committed)", async () => {
    const s = await stores();
    const fetchFn = vi.fn(async () => new Response("ok"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const jobs = {
      enqueue: vi.fn(async () => {
        throw new Error("queue unavailable");
      }),
    } as unknown as Jobs;
    const plugin = createWebhookPlugin({ ...s, jobs, fetchFn: fetchFn as any, mode: "sync" });

    await plugin.afterCommit!(record(), undefined as any);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(await s.deliveryStore.list({ tenantId: "acme" })).toHaveLength(1);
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

  it("maps 5xx to a retryable failure and keeps the outbox row pending", async () => {
    const s = await stores();
    await s.outboxStore.record(record());
    const fetchFn = vi.fn(async () => new Response("boom", { status: 503 }));
    const job = createWebhookDeliveryJob({ ...s, fetchFn: fetchFn as any });

    const error = await job.handler!({ record: record() }, handlerCtx()).catch((e) => e);
    expect(isJobError(error)).toBe(true);
    expect(error.retryable).toBe(true);
    expect(s.outboxStore.entries[0].status).toBe("pending");
    expect(s.outboxStore.entries[0].nextRetryAt).toBeTruthy();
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
