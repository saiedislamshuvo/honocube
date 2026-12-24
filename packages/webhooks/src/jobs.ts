/**
 * Webhook delivery on background jobs — opt-in first user of the jobs
 * contracts (Issue 3).
 *
 * Without a `jobs` client the plugin keeps its existing behaviour
 * exactly: inline delivery after commit (`mode: "sync" | "async"`)
 * plus the outbox poll (`processOutboxQueue` / `listDue`) for retries.
 * With `createWebhookPlugin({ jobs })`, `afterCommit` instead enqueues
 * one `webhooks.deliver` job per outbox record and the queue owns
 * retry/backoff/dead-lettering; the outbox row is still recorded first
 * (same transaction/batch seam) and the handler still writes delivery
 * records and the outbox status transition, so the admin routes and
 * delivery log look the same either way.
 *
 * Wiring is contracts-only: this package depends on the `Jobs`
 * interface and `defineJob` from `@honocube/contracts`, never on
 * `@honocube/jobs`, so there is no dependency cycle and any
 * `QueueAdapter` transport works. The developer registers the handler
 * in their own registry/runner:
 *
 * ```ts
 * const webhookDelivery = { endpointStore, deliveryStore, outboxStore };
 * const jobs = createJobs({
 *   adapter,
 *   jobs: [createWebhookDeliveryJob(webhookDelivery)],
 * });
 * createWebhookPlugin({ ...webhookDelivery, jobs });
 * ```
 *
 * Tenancy must match on both sides: the job is tenant-required and the
 * record's tenant is stamped into the envelope, so a single-tenant
 * deployment passes `tenancy: { mode: "single" }` to `createJobs` as
 * well as to the plugin (the reserved single-tenant bucket is not a
 * real tenant and enqueueing it into a multi-tenant jobs client
 * throws — the plugin then falls back to inline delivery and logs,
 * rather than losing the event).
 *
 * Delivery is at-least-once, as everywhere in jobs: a retry re-delivers
 * to every matching endpoint, including ones that already succeeded
 * (the same semantics as the existing outbox retry). Receivers should
 * dedupe on the outbox record id in the payload. The idempotency key
 * (`webhooks.deliver:<outboxId>`, scoped to job + tenant) dedupes
 * duplicate enqueues where the transport/runner can.
 */

import {
  defineJob,
  isWebhookEventMatch,
  JobError,
  nonRetryableJobError,
  scopeForEventTenant,
  tenantScopeMatches,
  toJsonSafe,
  type EnqueueResult,
  type JobDefinition,
  type JobRetryPolicy,
  type Jobs,
  type OutboundUrlOptions,
  type OutboxRecord,
  type PluginTenancyOptions,
} from "@honocube/contracts";
import { dispatchSingleWebhook, toWebhookEndpointConfig, calculateRetryBackoff } from "./pipeline.js";
import type { DeliveryStore, OutboxStore, WebhookEndpointStore } from "./store.js";

/** Job name for webhook delivery. Stable wire name — do not rename. */
export const WEBHOOK_DELIVERY_JOB_NAME = "webhooks.deliver";

/**
 * Job payload: the outbox record snapshot (JSON-safe copy). Endpoints
 * are *not* snapshotted — matching is evaluated at delivery time
 * against the endpoint store, so an endpoint registered or disabled
 * between enqueue and delivery is honoured. Endpoint secrets never
 * travel in the payload.
 */
export interface WebhookDeliveryJobPayload {
  record: OutboxRecord;
}

export interface WebhookDeliveryJobOptions {
  endpointStore: WebhookEndpointStore;
  deliveryStore: DeliveryStore;
  /** When given, the handler writes the outbox status transition. */
  outboxStore?: OutboxStore;
  fetchFn?: typeof fetch;
  /** Operator-owned SSRF egress policy — same option as the plugin. */
  outbound?: OutboundUrlOptions;
  /** Must match the plugin's tenancy (see module doc). */
  tenancy?: PluginTenancyOptions;
  /** Total delivery attempts. Default 3 (plugin default). */
  maxAttempts?: number;
  /** Base backoff, ms. Default 1000 (plugin default). */
  retryBackoffMs?: number;
}

/**
 * Maps the plugin's existing retry knobs onto a job retry policy,
 * exactly: delay after failed attempt `n` is
 * `min(3_600_000, retryBackoffMs * 2^(n-1))` — the same curve as
 * `calculateRetryBackoff`, with jitter off so the mapping is exact.
 */
export function webhookDeliveryRetryPolicy(options?: {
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
 * with. Same name/tenant/retry as the handler definition, so the
 * envelope carries the mapped policy even from a producer-only
 * process.
 */
export function webhookDeliveryJobDefinition(options?: {
  maxAttempts?: number;
  retryBackoffMs?: number;
}): JobDefinition<WebhookDeliveryJobPayload, typeof WEBHOOK_DELIVERY_JOB_NAME> {
  return defineJob<WebhookDeliveryJobPayload, typeof WEBHOOK_DELIVERY_JOB_NAME>({
    name: WEBHOOK_DELIVERY_JOB_NAME,
    description: "Deliver one webhook outbox record to its matching endpoints.",
    tenant: "required",
    retry: webhookDeliveryRetryPolicy(options),
  });
}

/**
 * Enqueues one outbox record for delivery. Tenant is resolved from the
 * record under the plugin tenancy rules: an unstamped record in multi
 * mode matches no endpoint and is not enqueued (returns `undefined`,
 * preserving the inline path's deliver-to-nobody behaviour); in single
 * mode the bucket is stamped (the jobs client must also be
 * single-tenant — see module doc).
 */
export async function enqueueWebhookDelivery(
  jobs: Jobs,
  record: OutboxRecord,
  options?: {
    tenancy?: PluginTenancyOptions;
    maxAttempts?: number;
    retryBackoffMs?: number;
  }
): Promise<EnqueueResult | undefined> {
  const scope = scopeForEventTenant(record.tenantId, options?.tenancy);
  if (!scope) return undefined;
  const snapshot = toJsonSafe(record) as OutboxRecord;
  return jobs.enqueue(
    webhookDeliveryJobDefinition(options),
    { record: snapshot },
    {
      tenantId: scope.tenantId,
      idempotencyKey: `${WEBHOOK_DELIVERY_JOB_NAME}:${record.id}`,
      context: {
        tenantId: scope.tenantId,
        metadata: {
          resource: record.resource,
          event: String(record.event),
          recordId: String(record.recordId),
          outboxId: record.id,
        },
      },
    }
  );
}

/** One endpoint failure, classified for the job retry decision. */
export interface WebhookDeliveryFailure {
  endpointUrl: string;
  statusCode: number | null;
  error: string;
  retryable: boolean;
}

export interface WebhookDeliveryResult {
  /** Endpoints matched at delivery time (0 = nothing to do). */
  matched: number;
  allOk: boolean;
  attempt: number;
  lastError: string | null;
  failures: WebhookDeliveryFailure[];
}

/**
 * Retryable vs non-retryable, stated once: 408/429/5xx and transport
 * errors (DNS, timeout, reset) may heal; a blocked outbound URL
 * (egress policy) and other 4xx/3xx answers will not heal by
 * redelivering the identical request, so they dead-letter.
 */
export function isRetryableWebhookFailure(delivery: {
  statusCode?: number | null;
  error?: string | null;
}): boolean {
  const status = delivery.statusCode ?? null;
  if (status !== null) {
    return status === 408 || status === 429 || status >= 500;
  }
  if (delivery.error?.startsWith("Blocked outbound webhook URL")) return false;
  return true;
}

/**
 * The delivery core shared by the plugin's inline path and the job
 * handler: match endpoints for the record's tenant, dispatch to each,
 * record deliveries, write the outbox status transition. Behaviour is
 * the pre-jobs inline behaviour; `attempt` is the only input that
 * differs (inline: `record.attempts + 1`; job: the envelope attempt),
 * plus `deadLetterOnNonRetryable`, which only the job handler sets —
 * inline/outbox-poll retries keep their existing attempt budget for
 * every failure class.
 */
export async function deliverWebhookRecord(
  record: OutboxRecord,
  options: WebhookDeliveryJobOptions & {
    attempt: number;
    deadLetterOnNonRetryable?: boolean;
  }
): Promise<WebhookDeliveryResult> {
  const maxAttempts = options.maxAttempts ?? 3;
  const retryBackoffMs = options.retryBackoffMs ?? 1000;
  const scope = scopeForEventTenant(record.tenantId, options.tenancy);
  // Unstamped record in multi mode delivers to no endpoint (C4).
  if (!scope) {
    return { matched: 0, allOk: true, attempt: options.attempt, lastError: null, failures: [] };
  }
  const all = await options.endpointStore.list(scope);
  const matching = all.filter(
    (ep) =>
      ep.enabled !== false &&
      tenantScopeMatches(scope, ep.tenantId) &&
      isWebhookEventMatch(ep.events, record.resource, record.event)
  );
  if (matching.length === 0) {
    return { matched: 0, allOk: true, attempt: options.attempt, lastError: null, failures: [] };
  }

  const attempt = options.attempt;
  // dispatchSingleWebhook stamps delivery.attempt from record.attempts;
  // align it with the attempt actually being made (job retries carry
  // the original record snapshot).
  const dispatchRecord: OutboxRecord = { ...record, attempts: attempt - 1 };
  const failures: WebhookDeliveryFailure[] = [];
  let lastError: string | null = null;

  for (const ep of matching) {
    const delivery = await dispatchSingleWebhook(
      toWebhookEndpointConfig(ep),
      dispatchRecord,
      { fetchFn: options.fetchFn, outbound: options.outbound }
    );
    await options.deliveryStore.record({
      ...delivery,
      tenantId: delivery.tenantId ?? scope.tenantId,
    });
    if (
      delivery.error ||
      (delivery.statusCode && (delivery.statusCode < 200 || delivery.statusCode >= 300))
    ) {
      lastError = delivery.error ?? `HTTP ${delivery.statusCode}`;
      failures.push({
        endpointUrl: ep.url,
        statusCode: delivery.statusCode ?? null,
        error: lastError,
        retryable: isRetryableWebhookFailure(delivery),
      });
    }
  }

  const allOk = failures.length === 0;
  const anyRetryable = failures.some((f) => f.retryable);
  const deadLettered =
    !allOk &&
    (attempt >= maxAttempts || (options.deadLetterOnNonRetryable === true && !anyRetryable));

  if (options.outboxStore?.updateStatus) {
    await options.outboxStore.updateStatus(record.id, {
      status: allOk ? "delivered" : deadLettered ? "failed" : "pending",
      attempts: attempt,
      lastError,
      nextRetryAt:
        !allOk && !deadLettered
          ? new Date(Date.now() + calculateRetryBackoff(attempt, retryBackoffMs)).toISOString()
          : null,
    });
  }

  return { matched: matching.length, allOk, attempt, lastError, failures };
}

/**
 * The handler definition to register in your jobs registry/runner.
 * Shares stores/config with the plugin (pass the same options object).
 * Throws retryable when any endpoint failure may heal, non-retryable
 * when every failure is permanent; resolves when delivered or when no
 * endpoint matches at delivery time.
 */
export function createWebhookDeliveryJob(
  options: WebhookDeliveryJobOptions
): JobDefinition<WebhookDeliveryJobPayload, typeof WEBHOOK_DELIVERY_JOB_NAME> {
  for (const key of ["endpointStore", "deliveryStore"] as const) {
    if (!options?.[key]) {
      throw new Error(
        `createWebhookDeliveryJob: ${key} is required — pass the same stores ` +
          `given to createWebhookPlugin.`
      );
    }
  }
  return defineJob<WebhookDeliveryJobPayload, typeof WEBHOOK_DELIVERY_JOB_NAME>(
    WEBHOOK_DELIVERY_JOB_NAME,
    async (payload, ctx) => {
      const record = payload?.record;
      if (!record || typeof record.id !== "string" || typeof record.resource !== "string") {
        throw nonRetryableJobError(
          "webhooks.deliver payload is missing its outbox record; dead-lettering.",
          "WEBHOOK_DELIVERY_PAYLOAD_INVALID"
        );
      }
      // Fail closed on tenant: the envelope tenant (stamped at enqueue
      // from the record) is authoritative. A payload claiming another
      // tenant is corrupt/forged — never deliver it under either.
      if (options.tenancy?.mode !== "single") {
        if (ctx.tenantId === undefined) {
          throw nonRetryableJobError(
            "webhooks.deliver envelope carries no tenant; refusing to deliver unstamped.",
            "WEBHOOK_DELIVERY_TENANT_REQUIRED"
          );
        }
        if (record.tenantId == null || String(record.tenantId) !== ctx.tenantId) {
          throw nonRetryableJobError(
            `webhooks.deliver record tenant "${String(record.tenantId)}" does not match ` +
              `the envelope tenant "${ctx.tenantId}"; refusing to deliver.`,
            "WEBHOOK_DELIVERY_TENANT_MISMATCH"
          );
        }
      }
      const result = await deliverWebhookRecord(record, {
        ...options,
        attempt: ctx.attempt,
        deadLetterOnNonRetryable: true,
      });
      if (result.allOk) return;
      const summary = result.failures
        .map((f) => `${f.endpointUrl}: ${f.error}`)
        .join("; ");
      if (result.failures.some((f) => f.retryable)) {
        throw new JobError(`Webhook delivery failed (retryable): ${summary}`, {
          code: "WEBHOOK_DELIVERY_FAILED",
          retryable: true,
        });
      }
      throw nonRetryableJobError(
        `Webhook delivery failed (non-retryable): ${summary}`,
        "WEBHOOK_DELIVERY_FAILED"
      );
    },
    {
      description: "Deliver one webhook outbox record to its matching endpoints.",
      tenant: "required",
      retry: webhookDeliveryRetryPolicy(options),
    }
  );
}
