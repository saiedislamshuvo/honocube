import { describe, expect, it } from "vitest";
import {
  createJobEnvelope,
  createJobRegistry,
  defineJob,
  jobIdempotencyScopeKey,
  jobRetryDelayMs,
  JobError,
  JobTenantError,
  nonRetryableJobError,
  parseJobEnvelope,
  resolveJobRetryPolicy,
  resolveJobTenantId,
} from "../src/jobs.js";
import { SINGLE_TENANT_ID } from "../src/plugin-tenant.js";

const sendWelcome = defineJob<{ userId: string }>(
  "send-welcome-email",
  async () => {},
  { retry: { maxAttempts: 5, jitter: "none" } }
);

describe("defineJob / registry", () => {
  it("defines from name+handler and from object form", () => {
    expect(sendWelcome.name).toBe("send-welcome-email");
    const producerOnly = defineJob<{ id: string }>({ name: "index-record" });
    expect(producerOnly.handler).toBeUndefined();
  });

  it("rejects invalid names, handlers, tenant modes and retry policies", () => {
    expect(() => defineJob("bad name!", async () => {})).toThrow(/Job name/);
    expect(() => defineJob({ name: "ok", handler: "nope" as any })).toThrow(/handler/);
    expect(() => defineJob({ name: "ok", tenant: "all" as any })).toThrow(/tenant/);
    expect(() => defineJob("ok", async () => {}, { retry: { maxAttempts: 0 } })).toThrow(
      /maxAttempts/
    );
  });

  it("registry is code-registered once for all tenants; duplicates fail fast", () => {
    const registry = createJobRegistry([sendWelcome]);
    expect(registry.has("send-welcome-email")).toBe(true);
    expect(registry.names()).toEqual(["send-welcome-email"]);
    expect(() => registry.register(sendWelcome)).toThrow(/already registered/);
    const other = defineJob("cleanup", async () => {}, { tenant: "none" });
    expect(registry.register(other)).toBe(registry);
    expect(registry.list().map((job) => job.name)).toEqual([
      "send-welcome-email",
      "cleanup",
    ]);
  });
});

describe("retry policy", () => {
  it("layers definition then enqueue overrides over defaults", () => {
    const resolved = resolveJobRetryPolicy(
      { maxAttempts: 5, initialDelayMs: 500 },
      { initialDelayMs: 250 }
    );
    expect(resolved).toEqual({
      maxAttempts: 5,
      initialDelayMs: 250,
      maxDelayMs: 60_000,
      backoffMultiplier: 2,
      jitter: "full",
    });
    expect(resolveJobRetryPolicy()).toMatchObject({ maxAttempts: 3 });
  });

  it("computes exponential backoff capped at maxDelayMs", () => {
    const policy = resolveJobRetryPolicy({
      initialDelayMs: 1000,
      maxDelayMs: 5000,
      backoffMultiplier: 2,
      jitter: "none",
    });
    expect(jobRetryDelayMs(policy, 1)).toBe(1000);
    expect(jobRetryDelayMs(policy, 2)).toBe(2000);
    expect(jobRetryDelayMs(policy, 3)).toBe(4000);
    expect(jobRetryDelayMs(policy, 4)).toBe(5000);
    expect(jobRetryDelayMs(policy, 10)).toBe(5000);
  });

  it("full jitter randomises within [0, computed] via injectable random", () => {
    const policy = resolveJobRetryPolicy({ initialDelayMs: 1000, jitter: "full" });
    expect(jobRetryDelayMs(policy, 1, () => 0)).toBe(0);
    expect(jobRetryDelayMs(policy, 1, () => 0.5)).toBe(500);
    expect(jobRetryDelayMs(policy, 1, () => 1)).toBe(1000);
  });

  it("rejects invalid policy values instead of ignoring them", () => {
    expect(() => resolveJobRetryPolicy({ maxAttempts: 1.5 })).toThrow(/maxAttempts/);
    expect(() => resolveJobRetryPolicy({ initialDelayMs: -1 })).toThrow(/initialDelayMs/);
    expect(() => resolveJobRetryPolicy({ backoffMultiplier: 0.5 })).toThrow(
      /backoffMultiplier/
    );
    expect(() => resolveJobRetryPolicy({ jitter: "some" as any })).toThrow(/jitter/);
  });
});

describe("tenant propagation (fail closed)", () => {
  it("required job without a tenant throws; with tenant stamps envelope + context", () => {
    expect(() => createJobEnvelope(sendWelcome, { userId: "u1" })).toThrow(JobTenantError);
    const { envelope } = createJobEnvelope(sendWelcome, { userId: "u1" }, { tenantId: 42 });
    expect(envelope.tenantId).toBe("42");
    expect(envelope.context.tenantId).toBe("42");
  });

  it("context.tenantId propagates; conflicting tenant sources throw", () => {
    const { envelope } = createJobEnvelope(
      sendWelcome,
      { userId: "u1" },
      { context: { tenantId: "acme", actorId: "user-9", requestId: "req-1" } }
    );
    expect(envelope.tenantId).toBe("acme");
    expect(envelope.context).toMatchObject({ actorId: "user-9", requestId: "req-1" });
    expect(() =>
      createJobEnvelope(
        sendWelcome,
        { userId: "u1" },
        { tenantId: "acme", context: { tenantId: "other" } }
      )
    ).toThrow(/conflicts/);
  });

  it("tenant:none system jobs reject a tenant stamp", () => {
    const cleanup = defineJob("cleanup", async () => {}, { tenant: "none" });
    expect(createJobEnvelope(cleanup, null).envelope.tenantId).toBeUndefined();
    expect(() => createJobEnvelope(cleanup, null, { tenantId: "acme" })).toThrow(
      JobTenantError
    );
  });

  it("tenant:optional runs unstamped but propagates when present", () => {
    const digest = defineJob("digest", async () => {}, { tenant: "optional" });
    expect(createJobEnvelope(digest, null).envelope.tenantId).toBeUndefined();
    expect(createJobEnvelope(digest, null, { tenantId: "acme" }).envelope.tenantId).toBe(
      "acme"
    );
  });

  it("single-tenant mode stamps the bucket; the bucket is not a real tenant in multi mode", () => {
    const { envelope } = createJobEnvelope(
      sendWelcome,
      { userId: "u1" },
      { tenancy: { mode: "single" } }
    );
    expect(envelope.tenantId).toBe(SINGLE_TENANT_ID);
    expect(() =>
      createJobEnvelope(sendWelcome, { userId: "u1" }, { tenantId: SINGLE_TENANT_ID })
    ).toThrow(/reserved/);
    expect(
      resolveJobTenantId(sendWelcome, {}, { mode: "single", singleTenantId: "acme" })
    ).toBe("acme");
  });

  it("name-only enqueue defaults to tenant-required", () => {
    expect(() => createJobEnvelope("some-job", { a: 1 })).toThrow(JobTenantError);
    expect(
      createJobEnvelope("some-job", { a: 1 }, { tenantId: "acme" }).envelope.name
    ).toBe("some-job");
  });
});

describe("createJobEnvelope", () => {
  const now = Date.parse("2026-12-24T12:00:00.000Z");

  it("builds a versioned envelope with attempt budget from the definition", () => {
    const { envelope, delayMs } = createJobEnvelope(
      sendWelcome,
      { userId: "u1" },
      { tenantId: "acme", idempotencyKey: "welcome:u1", now, jobId: "job-1" }
    );
    expect(delayMs).toBe(0);
    expect(envelope).toMatchObject({
      v: 1,
      id: "job-1",
      name: "send-welcome-email",
      payload: { userId: "u1" },
      tenantId: "acme",
      idempotencyKey: "welcome:u1",
      attempt: 1,
      maxAttempts: 5,
      enqueuedAt: "2026-12-24T12:00:00.000Z",
    });
    expect(envelope.runAt).toBeUndefined();
  });

  it("delayMs and runAt schedule first delivery; past runAt is immediate", () => {
    const delayed = createJobEnvelope(
      sendWelcome,
      { userId: "u1" },
      { tenantId: "acme", delayMs: 90_000, now }
    );
    expect(delayed.delayMs).toBe(90_000);
    expect(delayed.envelope.runAt).toBe("2026-12-24T12:01:30.000Z");

    const scheduled = createJobEnvelope(
      sendWelcome,
      { userId: "u1" },
      { tenantId: "acme", runAt: new Date(now + 5_000), now }
    );
    expect(scheduled.delayMs).toBe(5_000);

    const past = createJobEnvelope(
      sendWelcome,
      { userId: "u1" },
      { tenantId: "acme", runAt: "2026-12-24T11:00:00.000Z", now }
    );
    expect(past.delayMs).toBe(0);
    expect(past.envelope.runAt).toBeUndefined();
  });

  it("rejects delay+runAt together, bad delays, empty idempotency keys", () => {
    const base = { tenantId: "acme", now };
    expect(() =>
      createJobEnvelope(sendWelcome, { userId: "u" }, { ...base, delayMs: 1, runAt: now })
    ).toThrow(/not both/);
    expect(() =>
      createJobEnvelope(sendWelcome, { userId: "u" }, { ...base, delayMs: -5 })
    ).toThrow(/delayMs/);
    expect(() =>
      createJobEnvelope(sendWelcome, { userId: "u" }, { ...base, runAt: "not-a-date" })
    ).toThrow(/runAt/);
    expect(() =>
      createJobEnvelope(sendWelcome, { userId: "u" }, { ...base, idempotencyKey: "  " })
    ).toThrow(/idempotencyKey/);
  });

  it("rejects non-JSON-safe payloads (functions, Dates, cycles, bigint, undefined)", () => {
    const base = { tenantId: "acme" };
    expect(() => createJobEnvelope(sendWelcome, undefined as any, base)).toThrow(/payload/);
    expect(() =>
      createJobEnvelope(sendWelcome, { userId: (() => "u") as any }, base)
    ).toThrow(/JSON-safe/);
    expect(() =>
      createJobEnvelope(sendWelcome, { userId: new Date() as any }, base)
    ).toThrow(/JSON-safe/);
    const cyclic: any = { userId: "u" };
    cyclic.self = cyclic;
    expect(() => createJobEnvelope(sendWelcome, cyclic, base)).toThrow(/circular/);
    expect(() =>
      createJobEnvelope(sendWelcome, { userId: 10n as any }, base)
    ).toThrow(/JSON-safe/);
  });

  it("per-enqueue retry overrides layer over the definition", () => {
    const { envelope } = createJobEnvelope(
      sendWelcome,
      { userId: "u1" },
      { tenantId: "acme", retry: { maxAttempts: 2 } }
    );
    expect(envelope.maxAttempts).toBe(2);
    expect(envelope.retry.jitter).toBe("none"); // from the definition
  });
});

describe("parseJobEnvelope", () => {
  it("round-trips an envelope through JSON", () => {
    const { envelope } = createJobEnvelope(
      sendWelcome,
      { userId: "u1" },
      { tenantId: "acme", idempotencyKey: "welcome:u1" }
    );
    expect(parseJobEnvelope(JSON.parse(JSON.stringify(envelope)))).toEqual(envelope);
  });

  it("rejects malformed bodies as non-retryable", () => {
    for (const body of [null, "x", { v: 2 }, { v: 1, id: "1" }, { v: 1, id: "1", name: "ok" }]) {
      try {
        parseJobEnvelope(body);
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(JobError);
        expect((error as JobError).retryable).toBe(false);
        expect((error as JobError).code).toBe("JOB_ENVELOPE_INVALID");
      }
    }
  });

  it("rejects a context tenant that disagrees with the envelope tenant", () => {
    const { envelope } = createJobEnvelope(sendWelcome, { userId: "u" }, { tenantId: "acme" });
    const forged = { ...envelope, context: { tenantId: "other" } };
    expect(() => parseJobEnvelope(forged)).toThrow(/does not match/);
  });
});

describe("error semantics + idempotency scoping", () => {
  it("JobError defaults retryable; nonRetryableJobError opts out", () => {
    expect(new JobError("boom").retryable).toBe(true);
    const fatal = nonRetryableJobError("gone", "RECORD_GONE");
    expect(fatal.retryable).toBe(false);
    expect(fatal.code).toBe("RECORD_GONE");
  });

  it("idempotency scope key separates job and tenant", () => {
    const a = jobIdempotencyScopeKey({ name: "j", tenantId: "a", idempotencyKey: "k" });
    const b = jobIdempotencyScopeKey({ name: "j", tenantId: "b", idempotencyKey: "k" });
    const c = jobIdempotencyScopeKey({ name: "x", tenantId: "a", idempotencyKey: "k" });
    expect(new Set([a, b, c]).size).toBe(3);
    expect(jobIdempotencyScopeKey({ name: "j", tenantId: "a" })).toBeUndefined();
  });
});
