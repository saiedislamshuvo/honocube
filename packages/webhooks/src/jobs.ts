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
 * throws — the record then stays `processing` for recovery, below).
 *
 * Single delivery path: in jobs mode the queue owns delivery and the
 * outbox poll must never race it. The plugin atomically claims the
 * record (`pending` → `processing` only, `OutboxStore.claimPending`)
 * *before* enqueueing — skipping the enqueue when the claim loses —
 * so `listDue` / `processOutboxQueue` never pick a jobs-owned
 * record and a record the poll already delivered is never
 * resurrected; a retryable
 * failure stays `processing` (the queue retry is the only retry),
 * and terminal `failed` rows are never poll-due. An enqueue failure
 * is ambiguous — the job may have landed — so there is deliberately
 * NO inline fallback: the record stays `processing` and
 * `recoverStuckWebhookDeliveries` re-enqueues records stuck there
 * past a lease, under the same idempotency key.
 *
 * Duplicate queue deliveries are idempotent where the outbox store
 * supports it (the shipped memory/Drizzle stores do): the handler
 * atomically claims the attempt (`OutboxStore.claim`) and acks
 * without delivering when the attempt was already claimed or the
 * record already reached a terminal state. Delivery itself remains
 * at-least-once across attempts — a retry re-delivers to every
 * matching endpoint, including ones that already succeeded — so
 * receivers should still dedupe on the outbox record id.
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
    /**
     * Status a retryable failure returns to. Inline/poll delivery
     * uses `"pending"` (poll-due at `nextRetryAt`); the jobs handler
     * uses `"processing"` so the outbox poll can never race the
     * queue retry — the queue is the single delivery path.
     */
    retryStatus?: "pending" | "processing";
    /**
     * Jobs mode: no matching endpoint is a terminal outcome (the job
     * acks), so mark the record delivered instead of leaving it
     * `processing` for recovery to re-enqueue forever.
     */
    markDeliveredWhenNoMatch?: boolean;
  }
): Promise<WebhookDeliveryResult> {
  const maxAttempts = options.maxAttempts ?? 3;
  const retryBackoffMs = options.retryBackoffMs ?? 1000;
  const scope = scopeForEventTenant(record.tenantId, options.tenancy);
  const noMatch = async (): Promise<WebhookDeliveryResult> => {
    if (options.markDeliveredWhenNoMatch && options.outboxStore?.updateStatus) {
      await options.outboxStore.updateStatus(record.id, {
        status: "delivered",
        attempts: options.attempt,
        lastError: null,
        nextRetryAt: null,
      });
    }
    return { matched: 0, allOk: true, attempt: options.attempt, lastError: null, failures: [] };
  };
  // Unstamped record in multi mode delivers to no endpoint (C4).
  if (!scope) return noMatch();
  const all = await options.endpointStore.list(scope);
  const matching = all.filter(
    (ep) =>
      ep.enabled !== false &&
      tenantScopeMatches(scope, ep.tenantId) &&
      isWebhookEventMatch(ep.events, record.resource, record.event)
  );
  if (matching.length === 0) return noMatch();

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
      status: allOk
        ? "delivered"
        : deadLettered
          ? "failed"
          : (options.retryStatus ?? "pending"),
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
      // Idempotency gate: claim this attempt atomically where the
      // store supports it. A duplicate delivery of an already-claimed
      // attempt, or one arriving after a terminal transition, acks
      // without delivering again. A record the store no longer has
      // dead-letters rather than resurrecting a cleared event.
      const outboxStore = options.outboxStore;
      if (outboxStore?.get) {
        const current = await outboxStore.get(record.id);
        if (!current) {
          throw nonRetryableJobError(
            `webhooks.deliver outbox record "${record.id}" no longer exists; refusing to deliver a cleared event.`,
            "WEBHOOK_DELIVERY_RECORD_GONE"
          );
        }
        if (current.status === "delivered" || current.status === "failed") {
          return; // terminal: duplicate delivery, ack without re-delivering
        }
      }
      if (outboxStore?.claim) {
        const claimed = await outboxStore.claim(record.id, ctx.attempt);
        if (!claimed) return; // duplicate/stale attempt: ack, do not deliver
      }
      const result = await deliverWebhookRecord(record, {
        ...options,
        attempt: ctx.attempt,
        deadLetterOnNonRetryable: true,
        retryStatus: "processing",
        markDeliveredWhenNoMatch: true,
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

export interface RecoverStuckWebhookDeliveriesOptions {
  jobs: Jobs;
  outboxStore: OutboxStore;
  tenancy?: PluginTenancyOptions;
  maxAttempts?: number;
  retryBackoffMs?: number;
  /**
   * How long a record may sit in `processing` before it counts as
   * stuck (enqueue never landed, consumer down, …). Default 15
   * minutes. Keep it comfortably above your queue's retry backoff —
   * recovering a record whose queue retry is still scheduled
   * re-enqueues a duplicate (the handler claim gate and the
   * idempotency key absorb most of those, receivers dedupe the rest).
   */
  stuckAfterMs?: number;
  limit?: number;
  /** Clock override (epoch ms), for tests. */
  now?: () => number;
}

/**
 * Recovery for jobs-mode records stuck in `processing`: the enqueue
 * failed ambiguously (no inline fallback, by design), the consumer
 * was down, or the job was lost. Re-enqueues each stuck record under
 * its original idempotency key after conditionally resetting the
 * attempt claim (`OutboxStore.resetClaim`: only the exact stuck
 * state read — still `processing`, same attempt count — resets, so
 * a queue retry that claimed a newer attempt, a terminal
 * transition, or another recovery run makes the reset lose and the
 * re-enqueue is skipped), so the fresh job's first attempt can
 * claim it. Run it on a schedule (cron) in jobs-mode deployments.
 * Returns the ids re-enqueued; records whose re-enqueue throws stay
 * `processing` for the next run.
 */
export async function recoverStuckWebhookDeliveries(
  options: RecoverStuckWebhookDeliveriesOptions
): Promise<string[]> {
  const { outboxStore } = options;
  if (!outboxStore?.listByStatus || !outboxStore?.resetClaim) {
    throw new Error(
      "recoverStuckWebhookDeliveries: outboxStore must implement listByStatus " +
        "and resetClaim (the shipped memory/Drizzle stores do) so the attempt " +
        "reset is conditional, never an unconditional rewind."
    );
  }
  const stuckAfterMs = options.stuckAfterMs ?? 15 * 60 * 1000;
  const nowMs = options.now?.() ?? Date.now();
  const processing = await outboxStore.listByStatus("processing", options.limit ?? 50);
  const recovered: string[] = [];
  for (const record of processing) {
    const touchedAt = Date.parse(record.updatedAt ?? record.createdAt);
    if (Number.isFinite(touchedAt) && nowMs - touchedAt < stuckAfterMs) continue;
    // Conditionally reset the attempt claim so the re-enqueued job
    // (attempt 1) can claim the record; the idempotency key is
    // unchanged. Losing the reset means the record moved since it
    // was read (newer queue claim, terminal, other recovery) —
    // skip it rather than re-opening the claim gate to two jobs.
    const reset = await outboxStore.resetClaim(
      record.id,
      record.attempts ?? 0
    );
    if (!reset) continue;
    try {
      const enqueued = await enqueueWebhookDelivery(options.jobs, record, {
        tenancy: options.tenancy,
        maxAttempts: options.maxAttempts,
        retryBackoffMs: options.retryBackoffMs,
      });
      if (enqueued) recovered.push(record.id);
    } catch (err) {
      console.error(
        `[@honocube/webhooks] recovery re-enqueue failed for outbox record ${record.id}; ` +
          `it stays processing for the next recovery run:`,
        err
      );
    }
  }
  return recovered;
}
