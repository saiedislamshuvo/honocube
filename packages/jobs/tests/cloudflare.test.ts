import { describe, expect, it, vi } from "vitest";
import {
  createCloudflareQueueAdapter,
  createCloudflareQueueHandler,
  createJobs,
  defineJob,
  type CloudflareQueueBinding,
  type CloudflareQueueMessage,
} from "../src/index.js";

function fakeBinding() {
  const sent: { body: any; options?: any }[] = [];
  const batches: { body: any; options?: any }[][] = [];
  const binding: CloudflareQueueBinding = {
    send: async (body, options) => {
      sent.push({ body, options });
    },
    sendBatch: async (messages) => {
      batches.push([...messages].map((m) => ({ body: m.body, options: m })));
    },
  };
  return { binding, sent, batches };
}

function fakeMessage(body: unknown, attempts = 1) {
  const calls = { ack: 0, retry: [] as (({ delaySeconds?: number } | undefined))[] };
  const message: CloudflareQueueMessage = {
    body,
    attempts,
    ack: () => {
      calls.ack += 1;
    },
    retry: (options) => {
      calls.retry.push(options);
    },
  };
  return { message, calls };
}

const sendWelcome = defineJob<{ userId: string }>("send-welcome", () => {}, {
  retry: { maxAttempts: 3, initialDelayMs: 1_500, jitter: "none" },
});

describe("createCloudflareQueueAdapter", () => {
  it("sends the envelope as JSON, mapping delayMs to delaySeconds (ceil)", async () => {
    const { binding, sent } = fakeBinding();
    const jobs = createJobs({
      adapter: createCloudflareQueueAdapter(binding),
      jobs: [sendWelcome],
    });
    await jobs.enqueue(sendWelcome, { userId: "u1" }, { tenantId: "acme" });
    await jobs.enqueue(
      sendWelcome,
      { userId: "u2" },
      { tenantId: "acme", delayMs: 1_500, idempotencyKey: "welcome:u2" }
    );
    expect(sent).toHaveLength(2);
    expect(sent[0]!.options).toEqual({ contentType: "json" });
    expect(sent[0]!.body).toMatchObject({
      v: 1,
      name: "send-welcome",
      payload: { userId: "u1" },
      tenantId: "acme",
      attempt: 1,
      maxAttempts: 3,
    });
    expect(sent[1]!.options).toEqual({ contentType: "json", delaySeconds: 2 });
    expect(sent[1]!.body.idempotencyKey).toBe("welcome:u2");
  });

  it("sendBatch chunks at 100 messages and validates delays before sending", async () => {
    const { binding, batches } = fakeBinding();
    const jobs = createJobs({
      adapter: createCloudflareQueueAdapter(binding),
      jobs: [sendWelcome],
    });
    const items = Array.from({ length: 101 }, (_, i) => ({
      job: sendWelcome,
      payload: { userId: `u${i}` },
      options: { tenantId: "acme" },
    }));
    const results = await jobs.enqueueBatch(items);
    expect(results).toHaveLength(101);
    expect(batches.map((batch) => batch.length)).toEqual([100, 1]);

    await expect(
      jobs.enqueueBatch([
        { job: sendWelcome, payload: { userId: "ok" }, options: { tenantId: "acme" } },
        {
          job: sendWelcome,
          payload: { userId: "far" },
          options: { tenantId: "acme", delayMs: 25 * 60 * 60 * 1000 },
        },
      ])
    ).rejects.toThrow(/24h/);
    expect(batches).toHaveLength(2); // nothing from the bad batch was sent
  });

  it("enqueue delay beyond 24h throws instead of silently clamping", async () => {
    const { binding, sent } = fakeBinding();
    const jobs = createJobs({
      adapter: createCloudflareQueueAdapter(binding),
      jobs: [sendWelcome],
    });
    await expect(
      jobs.enqueue(
        sendWelcome,
        { userId: "u1" },
        { tenantId: "acme", delayMs: 86_401_000 }
      )
    ).rejects.toThrow(/delaySeconds/);
    expect(sent).toHaveLength(0);
  });
});

describe("createCloudflareQueueHandler", () => {
  const produce = async (job: any, options: any = {}) => {
    const { binding, sent } = fakeBinding();
    const jobs = createJobs({ adapter: createCloudflareQueueAdapter(binding), jobs: [job] });
    await jobs.enqueue(job, options.payload ?? null, options.enqueue);
    return sent[0]!.body;
  };

  it("acks successes, retries failures with delaySeconds, per message", async () => {
    const seen: string[] = [];
    const job = defineJob<{ userId: string }>(
      "send-welcome",
      (payload, ctx) => {
        seen.push(`${ctx.tenantId}:${payload.userId}:attempt${ctx.attempt}`);
        if (payload.userId === "bad") throw new Error("smtp down");
      },
      { retry: { maxAttempts: 3, initialDelayMs: 1_500, jitter: "none" } }
    );
    const handler = createCloudflareQueueHandler({ jobs: [job] });
    const good = fakeMessage(await produce(job, { payload: { userId: "u1" }, enqueue: { tenantId: "acme" } }));
    const bad = fakeMessage(
      await produce(job, { payload: { userId: "bad" }, enqueue: { tenantId: "acme" } })
    );
    const unknown = fakeMessage({ v: 1, id: "x", name: "ghost", payload: null, attempt: 1, maxAttempts: 3, context: {}, enqueuedAt: "2026-12-24T12:00:00.000Z" });

    const results = await handler({
      queue: "jobs",
      messages: [good.message, bad.message, unknown.message],
    });

    expect(results.map((r) => r.status)).toEqual(["completed", "retry", "dead-letter"]);
    expect(seen).toEqual(["acme:u1:attempt1", "acme:bad:attempt1"]);
    expect(good.calls).toEqual({ ack: 1, retry: [] });
    expect(bad.calls).toEqual({ ack: 0, retry: [{ delaySeconds: 2 }] }); // 1500ms ceil
    expect(unknown.calls).toEqual({ ack: 1, retry: [] });
    expect(results[2]).toMatchObject({ reason: "unknown-job" });
  });

  it("uses message.attempts: last transport attempt dead-letters and acks", async () => {
    const handlerFn = vi.fn(() => {
      throw new Error("still down");
    });
    const job = defineJob("send-welcome", handlerFn, {
      retry: { maxAttempts: 3, initialDelayMs: 1_000, jitter: "none" },
    });
    const dead: any[] = [];
    const handler = createCloudflareQueueHandler({
      jobs: [job],
      onDeadLetter: (result) => {
        dead.push(result);
      },
    });
    // Same body redelivered: envelope.attempt is still 1, transport says 3.
    const body = await produce(job, { enqueue: { tenantId: "acme" } });
    const last = fakeMessage(body, 3);
    const results = await handler({ queue: "jobs", messages: [last.message] });
    expect(results[0]).toMatchObject({
      status: "dead-letter",
      reason: "max-attempts",
      attempt: 3,
      tenantId: "acme",
    });
    expect(last.calls).toEqual({ ack: 1, retry: [] });
    expect(dead).toHaveLength(1);
    expect(dead[0].envelope.id).toBe(body.id);
  });

  it("tenant-required job delivered unstamped dead-letters, handler not run", async () => {
    const handlerFn = vi.fn();
    const job = defineJob("send-welcome", handlerFn);
    const handler = createCloudflareQueueHandler({ jobs: [job] });
    const unstamped = fakeMessage({
      v: 1,
      id: "x",
      name: "send-welcome",
      payload: { userId: "u1" },
      attempt: 1,
      maxAttempts: 3,
      context: {},
      enqueuedAt: "2026-12-24T12:00:00.000Z",
    });
    const results = await handler({ queue: "jobs", messages: [unstamped.message] });
    expect(results[0]).toMatchObject({ status: "dead-letter", reason: "tenant-required" });
    expect(handlerFn).not.toHaveBeenCalled();
    expect(unstamped.calls.ack).toBe(1);
  });
});

describe("createCloudflareQueueHandler(jobs) wiring (P1)", () => {
  it("runner options from createJobs reach the Cloudflare consumer", async () => {
    const { binding, sent } = fakeBinding();
    const handlerFn = vi.fn();
    const job = defineJob("send-welcome", handlerFn, {
      retry: { maxAttempts: 3, jitter: "none" },
    });
    const dead: any[] = [];
    const { createMemoryJobIdempotencyStore } = await import("../src/index.js");
    const jobs = createJobs({
      adapter: createCloudflareQueueAdapter(binding),
      jobs: [job],
      onDeadLetter: (result) => { dead.push(result); },
      idempotencyStore: createMemoryJobIdempotencyStore(),
    });
    await jobs.enqueue(job, null, { tenantId: "acme", idempotencyKey: "w:u1" });
    const body = sent[0]!.body;

    const handler = createCloudflareQueueHandler(jobs);
    const first = fakeMessage(body);
    const dupe = fakeMessage(body);
    const ghost = fakeMessage({
      v: 1, id: "x", name: "ghost", payload: null, attempt: 1,
      maxAttempts: 3, context: {}, enqueuedAt: "2026-12-24T12:00:00.000Z",
    });
    const results = await handler({
      queue: "jobs",
      messages: [first.message, dupe.message, ghost.message],
    });
    // Dedupe store from createJobs acked the duplicate; handler ran once.
    expect(results.map((r) => r.status)).toEqual(["completed", "duplicate", "dead-letter"]);
    expect(handlerFn).toHaveBeenCalledTimes(1);
    expect(dupe.calls.ack).toBe(1);
    // onDeadLetter from createJobs fired for the unknown job.
    expect(dead).toHaveLength(1);
    expect(dead[0]).toMatchObject({ reason: "unknown-job", name: "ghost" });
  });

  it("unknown handler/adapter options fail loud", () => {
    const { binding } = fakeBinding();
    expect(() => createCloudflareQueueAdapter(binding, { contenttype: "json" } as any))
      .toThrow(/unknown option "contenttype"/);
    expect(() => createCloudflareQueueHandler({ jobs: [], onDeadletter: () => {} } as any))
      .toThrow(/unknown option "onDeadletter"/);
  });
});
