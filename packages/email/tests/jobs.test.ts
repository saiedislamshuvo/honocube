import { describe, it, expect, vi } from "vitest";
import {
  createJobEnvelope,
  isJobError,
  type JobHandlerContext,
  type Jobs,
} from "@honocube/contracts";
import { createApp } from "@honocube/api";
import { createEmailPlugin } from "../src/plugin.js";
import { createMemoryEmailTemplateStore } from "../src/store.js";
import {
  createEmailSendJob,
  enqueueEmailSend,
  isRetryableEmailFailure,
  EMAIL_SEND_JOB_NAME,
} from "../src/jobs.js";

const template = {
  id: "welcome",
  name: "Welcome",
  category: "transactional" as const,
  subject: "Welcome {{name}}",
  bodyHtml: "<p>Hello {{name}}</p>",
  bodyText: "Hello {{name}}",
  active: true,
  tenantId: "__single__",
};

/** Fake Jobs client: captures enqueue and builds the real envelope. */
const fakeJobs = () => {
  const calls: { job: any; payload: any; options: any }[] = [];
  const jobs = {
    enqueue: vi.fn(async (job: any, payload: any, options: any) => {
      calls.push({ job, payload, options });
      // Tenancy matches the plugin's single mode, as wiring requires:
      // a multi-tenant jobs client would reject the bucket stamp.
      const { envelope } = createJobEnvelope(job, payload, {
        ...options,
        tenancy: { mode: "single" },
      });
      return { id: envelope.id, name: envelope.name, tenantId: envelope.tenantId };
    }),
  } as unknown as Jobs;
  return { jobs, calls };
};

const handlerCtx = (overrides: Partial<JobHandlerContext> = {}): JobHandlerContext => ({
  jobId: "job-1",
  name: EMAIL_SEND_JOB_NAME,
  attempt: 1,
  maxAttempts: 3,
  tenantId: "acme",
  context: { tenantId: "acme" },
  enqueuedAt: new Date().toISOString(),
  ...overrides,
});

const sendRequest = (api: any, body: any) =>
  api.request("/email-templates/welcome/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("email on jobs — opt-in enqueue (Issue 3)", () => {
  it("send route enqueues the rendered snapshot instead of sending inline", async () => {
    const { jobs, calls } = fakeJobs();
    const sender = vi.fn(async () => {});
    const app = createApp({
      adapter: {} as any,
      plugins: [
        createEmailPlugin({
          public: true,
          tenancy: { mode: "single" },
          store: createMemoryEmailTemplateStore([template as any]),
          jobs,
          // No sender needed producer-side in jobs mode; even when one
          // is present it must not be called inline.
          sender: { send: sender as any },
          maxAttempts: 4,
          retryBackoffMs: 500,
        }),
      ],
    });

    const res = await sendRequest(app.defineApi({}), {
      to: "ada@example.test",
      data: { name: "Ada" },
      idempotencyKey: "welcome:ada",
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({ success: true, queued: true });
    expect(body.jobId).toBeTruthy();
    expect(sender).not.toHaveBeenCalled();

    expect(calls).toHaveLength(1);
    const { job, payload, options } = calls[0];
    expect(job.name).toBe(EMAIL_SEND_JOB_NAME);
    expect(job.handler).toBeUndefined(); // producer-side definition
    expect(payload).toMatchObject({
      to: "ada@example.test",
      subject: "Welcome Ada",
      templateId: "welcome",
    });
    expect(payload.html).toContain("Hello Ada");
    expect(options.tenantId).toBe("__single__");
    expect(options.idempotencyKey).toBe("welcome:ada");
    expect(options.context.metadata).toEqual({ templateId: "welcome" });

    const { envelope } = createJobEnvelope(job, payload, {
      ...options,
      tenancy: { mode: "single" },
    });
    expect(envelope.retry).toEqual({
      maxAttempts: 4,
      initialDelayMs: 500,
      maxDelayMs: 3_600_000,
      backoffMultiplier: 2,
      jitter: "none",
    });
  });

  it("enqueue failure answers 502 and sends nothing inline", async () => {
    const sender = vi.fn(async () => {});
    const jobs = {
      enqueue: vi.fn(async () => {
        throw new Error("queue unavailable");
      }),
    } as unknown as Jobs;
    const app = createApp({
      adapter: {} as any,
      plugins: [
        createEmailPlugin({
          public: true,
          tenancy: { mode: "single" },
          store: createMemoryEmailTemplateStore([template as any]),
          jobs,
          sender: { send: sender as any },
        }),
      ],
    });

    const res = await sendRequest(app.defineApi({}), {
      to: "ada@example.test",
      data: { name: "Ada" },
    });
    expect(res.status).toBe(502);
    expect(sender).not.toHaveBeenCalled();
  });

  it("rejects a jobs option that is not a jobs client", () => {
    expect(() =>
      createEmailPlugin({
        store: createMemoryEmailTemplateStore(),
        jobs: {} as any,
      })
    ).toThrow(/jobs must be/);
  });

  it("no-queue regression: inline send, and 501 without sender or jobs", async () => {
    const sender = vi.fn(async () => {});
    const app = createApp({
      adapter: {} as any,
      plugins: [
        createEmailPlugin({
          public: true,
          tenancy: { mode: "single" },
          store: createMemoryEmailTemplateStore([template as any]),
          sender: { send: sender as any },
        }),
      ],
    });
    const res = await sendRequest(app.defineApi({}), {
      to: "ada@example.test",
      data: { name: "Ada" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(sender).toHaveBeenCalledTimes(1);

    const noSender = createApp({
      adapter: {} as any,
      plugins: [
        createEmailPlugin({
          public: true,
          tenancy: { mode: "single" },
          store: createMemoryEmailTemplateStore([template as any]),
        }),
      ],
    });
    expect(
      (await sendRequest(noSender.defineApi({}), { to: "a@b.test", data: {} })).status
    ).toBe(501);
  });

  it("enqueueEmailSend propagates tenant and idempotency key", async () => {
    const { jobs, calls } = fakeJobs();
    const result = await enqueueEmailSend(
      jobs,
      { to: "ada@example.test", subject: "Hi", text: "Hello", templateId: "welcome" },
      { tenantId: "acme", idempotencyKey: "welcome:ada" }
    );
    expect(result.tenantId).toBe("acme");
    expect(calls[0].options).toMatchObject({
      tenantId: "acme",
      idempotencyKey: "welcome:ada",
    });
  });
});

describe("email.send handler", () => {
  it("executes the send through the EmailPort", async () => {
    const sender = vi.fn(async () => {});
    const job = createEmailSendJob({ sender: { send: sender as any } });
    await job.handler!(
      { to: "ada@example.test", subject: "Hi", html: "<p>Hi</p>", text: "Hi" },
      handlerCtx()
    );
    expect(sender).toHaveBeenCalledWith({
      to: "ada@example.test",
      subject: "Hi",
      html: "<p>Hi</p>",
      text: "Hi",
    });
  });

  it("maps transient sender failures to retryable", async () => {
    const job = createEmailSendJob({
      sender: {
        send: async () => {
          throw Object.assign(new Error("provider 503"), { status: 503 });
        },
      },
    });
    const error = await job
      .handler!({ to: "ada@example.test", subject: "Hi" }, handlerCtx())
      .catch((e) => e);
    expect(isJobError(error)).toBe(true);
    expect(error.retryable).toBe(true);
    expect(error.code).toBe("EMAIL_SEND_FAILED");
  });

  it("maps permanent sender failures to non-retryable", async () => {
    for (const failure of [
      Object.assign(new Error("bad address"), { statusCode: 422 }),
      Object.assign(new Error("rejected"), { retryable: false }),
    ]) {
      const job = createEmailSendJob({
        sender: {
          send: async () => {
            throw failure;
          },
        },
      });
      const error = await job
        .handler!({ to: "ada@example.test", subject: "Hi" }, handlerCtx())
        .catch((e) => e);
      expect(isJobError(error)).toBe(true);
      expect(error.retryable).toBe(false);
    }
  });

  it("dead-letters a malformed payload and fails closed without a tenant", async () => {
    const sender = vi.fn(async () => {});
    const job = createEmailSendJob({ sender: { send: sender as any } });

    const malformed = await job
      .handler!({ to: "", subject: "" } as any, handlerCtx())
      .catch((e) => e);
    expect(isJobError(malformed)).toBe(true);
    expect(malformed.retryable).toBe(false);

    const unstamped = await job
      .handler!(
        { to: "ada@example.test", subject: "Hi" },
        handlerCtx({ tenantId: undefined, context: {} })
      )
      .catch((e) => e);
    expect(isJobError(unstamped)).toBe(true);
    expect(unstamped.retryable).toBe(false);
    expect(sender).not.toHaveBeenCalled();
  });

  it("classifies sender failures", () => {
    expect(isRetryableEmailFailure(new Error("network"))).toBe(true);
    expect(isRetryableEmailFailure({ status: 500 })).toBe(true);
    expect(isRetryableEmailFailure({ status: 429 })).toBe(true);
    expect(isRetryableEmailFailure({ status: 400 })).toBe(false);
    expect(isRetryableEmailFailure({ retryable: false, status: 500 })).toBe(false);
    expect(isRetryableEmailFailure({ retryable: true, status: 400 })).toBe(true);
  });
});
