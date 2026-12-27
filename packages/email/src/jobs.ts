/**
 * Email sending on background jobs — opt-in first user of the jobs
 * contracts (Issue 3).
 *
 * Without a `jobs` client the plugin keeps its existing behaviour
 * exactly: `POST /email-templates/:id/send` renders and sends inline
 * through the `sender` (`EmailPort`), or answers 501 when no sender is
 * configured. With `createEmailPlugin({ jobs })` the route renders,
 * enqueues one `email.send` job, and answers `{ success, queued,
 * jobId }`; the queue owns retry/backoff/dead-lettering and the
 * handler sends through the `EmailPort` in the consumer process — so
 * the producer plugin no longer needs a `sender` of its own. An
 * enqueue failure answers 502 (nothing was queued; the caller can
 * retry) instead of silently sending inline.
 *
 * Wiring is contracts-only: this package depends on the `Jobs`
 * interface and `defineJob` from `@honocube/contracts`, never on
 * `@honocube/jobs`, so there is no dependency cycle and any
 * `QueueAdapter` transport works. The developer registers the handler
 * in their own registry/runner:
 *
 * ```ts
 * const jobs = createJobs({
 *   adapter,
 *   jobs: [createEmailSendJob({ sender })],
 * });
 * createEmailPlugin({ store, jobs });
 * ```
 *
 * The payload is the *rendered* message snapshot (to/subject/html/
 * text), not template id + data: what was rendered at send time is
 * what gets delivered, even if the template is edited or deleted
 * before the job runs. Note the rendered content therefore travels
 * through (and may rest in) your queue — treat queue access
 * accordingly. Delivery is at-least-once: a retry after a send whose
 * ack was lost can deliver twice, so pass an `idempotencyKey` (route
 * body or enqueue option) where your sender/transport can dedupe.
 *
 * Tenancy must match on both sides: the job is tenant-required and the
 * caller's resolved tenant is stamped into the envelope, so a
 * single-tenant deployment passes `tenancy: { mode: "single" }` to
 * `createJobs` as well as to the plugin.
 */

import {
  defineJob,
  isJobError,
  JobError,
  nonRetryableJobError,
  type EnqueueResult,
  type EmailPort,
  type JobDefinition,
  type JobRetryPolicy,
  type Jobs,
  type PluginTenancyOptions,
} from "@honocube/contracts";

/** Job name for email sending. Stable wire name — do not rename. */
export const EMAIL_SEND_JOB_NAME = "email.send";

/** The rendered message snapshot carried in the job payload. */
export interface EmailSendJobPayload {
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
  headers?: Record<string, string>;
  /** Template the message was rendered from, when known (metadata). */
  templateId?: string;
}

export interface EmailSendJobOptions {
  /** Sending adapter (Resend/SES/…) — the contracts `EmailPort`. */
  sender: EmailPort;
  /** Must match the plugin's tenancy (see module doc). */
  tenancy?: PluginTenancyOptions;
  /** Total send attempts. Default 3. */
  maxAttempts?: number;
  /** Base backoff, ms. Default 1000; doubles per attempt, 1h cap. */
  retryBackoffMs?: number;
}

/**
 * Retry policy for email sends, same shape/curve as webhooks:
 * delay after failed attempt `n` is
 * `min(3_600_000, retryBackoffMs * 2^(n-1))`, jitter off. (Email had
 * no pre-jobs retry knobs — inline sending was one attempt — so these
 * defaults only apply in jobs mode.)
 */
export function emailSendRetryPolicy(options?: {
  maxAttempts?: number;
  retryBackoffMs?: number;
}): JobRetryPolicy {
  return {
    maxAttempts: options?.maxAttempts ?? 3,
    initialDelayMs: options?.retryBackoffMs ?? 1000,
    maxDelayMs: 3_600_000,
    backoffMultiplier: 2,
    jitter: "none",
  };
}

/**
 * Producer-side definition (no handler): what the plugin enqueues
 * with. Same name/tenant/retry as the handler definition.
 */
export function emailSendJobDefinition(options?: {
  maxAttempts?: number;
  retryBackoffMs?: number;
}): JobDefinition<EmailSendJobPayload, typeof EMAIL_SEND_JOB_NAME> {
  return defineJob<EmailSendJobPayload, typeof EMAIL_SEND_JOB_NAME>({
    name: EMAIL_SEND_JOB_NAME,
    description: "Send one rendered transactional email.",
    tenant: "required",
    retry: emailSendRetryPolicy(options),
  });
}

/**
 * Enqueues one rendered message for sending. `tenantId` is the
 * caller's resolved tenant (never from a request body). Pass
 * `idempotencyKey` naming the logical send (e.g.
 * `welcome-email:<userId>`) to dedupe where the transport/runner can.
 */
export async function enqueueEmailSend(
  jobs: Jobs,
  message: EmailSendJobPayload,
  options: {
    tenantId: string;
    idempotencyKey?: string;
    maxAttempts?: number;
    retryBackoffMs?: number;
  }
): Promise<EnqueueResult> {
  return jobs.enqueue(emailSendJobDefinition(options), message, {
    tenantId: options.tenantId,
    ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
    context: {
      tenantId: options.tenantId,
      metadata: {
        ...(message.templateId ? { templateId: message.templateId } : {}),
      },
    },
  });
}

/**
 * Retryable vs non-retryable for sender failures, stated once: a
 * `JobError` keeps its own flag; an explicit `retryable: false` on the
 * thrown error, or an HTTP-ish `status`/`statusCode` of 4xx (except
 * 408/429), is permanent (bad address, rejected payload — redelivery
 * cannot heal it); everything else (network, 5xx, unknown) retries
 * until `maxAttempts`.
 */
export function isRetryableEmailFailure(error: unknown): boolean {
  if (isJobError(error)) return error.retryable;
  if (typeof error === "object" && error !== null) {
    const candidate = error as {
      retryable?: unknown;
      status?: unknown;
      statusCode?: unknown;
    };
    if (candidate.retryable === false) return false;
    if (candidate.retryable === true) return true;
    const status =
      typeof candidate.status === "number"
        ? candidate.status
        : typeof candidate.statusCode === "number"
          ? candidate.statusCode
          : undefined;
    if (status !== undefined) {
      return status === 408 || status === 429 || status >= 500;
    }
  }
  return true;
}

/**
 * The handler definition to register in your jobs registry/runner.
 * Validates the payload (a malformed message dead-letters instead of
 * looping), fails closed on tenant, sends through the `EmailPort`,
 * and maps sender failures onto retryable/non-retryable `JobError`s.
 */
export function createEmailSendJob(
  options: EmailSendJobOptions
): JobDefinition<EmailSendJobPayload, typeof EMAIL_SEND_JOB_NAME> {
  if (!options?.sender || typeof options.sender.send !== "function") {
    throw new Error(
      `createEmailSendJob: sender is required — an EmailPort adapter ` +
        `(Resend/SES/…); honocube ships no SMTP/API client.`
    );
  }
  const sender = options.sender;
  return defineJob<EmailSendJobPayload, typeof EMAIL_SEND_JOB_NAME>(
    EMAIL_SEND_JOB_NAME,
    async (payload, ctx) => {
      const to = payload?.to;
      const hasRecipient =
        (typeof to === "string" && to.trim() !== "") ||
        (Array.isArray(to) && to.length > 0 && to.every((t) => typeof t === "string" && t.trim() !== ""));
      if (!hasRecipient || typeof payload?.subject !== "string" || payload.subject === "") {
        throw nonRetryableJobError(
          "email.send payload needs a recipient and a subject; dead-lettering.",
          "EMAIL_SEND_PAYLOAD_INVALID"
        );
      }
      if (options.tenancy?.mode !== "single" && ctx.tenantId === undefined) {
        throw nonRetryableJobError(
          "email.send envelope carries no tenant; refusing to send unstamped.",
          "EMAIL_SEND_TENANT_REQUIRED"
        );
      }
      try {
        await sender.send({
          to: payload.to,
          subject: payload.subject,
          ...(payload.html !== undefined ? { html: payload.html } : {}),
          ...(payload.text !== undefined ? { text: payload.text } : {}),
          ...(payload.headers !== undefined ? { headers: payload.headers } : {}),
        });
      } catch (error) {
        if (isJobError(error)) throw error;
        const message = error instanceof Error ? error.message : String(error);
        throw new JobError(`Email send failed: ${message}`, {
          code: "EMAIL_SEND_FAILED",
          retryable: isRetryableEmailFailure(error),
          cause: error,
        });
      }
    },
    {
      description: "Send one rendered transactional email.",
      tenant: "required",
      retry: emailSendRetryPolicy(options),
    }
  );
}

/**
 * One delivery path for a rendered message, shared by the email
 * plugin's send route and the notification email channel: jobs mode
 * enqueues (queue owns retry; enqueue failure throws, never a silent
 * inline fallback), otherwise the `sender` sends inline. Throws when
 * neither is configured.
 */
export async function deliverRenderedEmail(
  options: {
    sender?: EmailPort;
    jobs?: Jobs;
    maxAttempts?: number;
    retryBackoffMs?: number;
  },
  message: EmailSendJobPayload,
  context: { tenantId: string; idempotencyKey?: string }
): Promise<{ queued: boolean; jobId?: string; deduplicated?: boolean }> {
  if (options.jobs) {
    const result = await enqueueEmailSend(options.jobs, message, {
      tenantId: context.tenantId,
      idempotencyKey: context.idempotencyKey,
      maxAttempts: options.maxAttempts,
      retryBackoffMs: options.retryBackoffMs,
    });
    return {
      queued: true,
      jobId: result.id,
      ...(result.deduplicated ? { deduplicated: true } : {}),
    };
  }
  if (!options.sender) {
    throw new Error(
      "no email sender configured — pass a sender (EmailPort adapter) or jobs with createEmailSendJob({ sender }) registered"
    );
  }
  await options.sender.send({
    to: message.to,
    subject: message.subject,
    ...(message.html !== undefined ? { html: message.html } : {}),
    ...(message.text !== undefined ? { text: message.text } : {}),
    ...(message.headers !== undefined ? { headers: message.headers } : {}),
  });
  return { queued: false };
}
