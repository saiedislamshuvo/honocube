/**
 * Scheduled exchange-rate refresh on background jobs.
 *
 * Rates are global platform data, so this is a system job
 * (`tenant: "none"`): the operator's scheduler (Cloudflare Cron
 * Trigger, VPS cron, …) enqueues it daily/hourly, the handler calls
 * the developer's `rateProvider` — whose API key stays in the
 * developer's own env/secret, never in Honocube — and upserts one
 * dated row per pair. No provider configured = no job needed:
 * a platform admin sets rates manually through the plugin routes.
 *
 * Idempotent by construction: a redelivered refresh upserts the
 * same (from, to, effectiveDate) rows. Enqueue with
 * `idempotencyKey: currencyRateRefreshKey(date)` to also dedupe at
 * the transport/runner where supported.
 *
 * ```ts
 * const jobs = createJobs({
 *   adapter,
 *   jobs: [createCurrencyRateRefreshJob({ manager })],
 * });
 * // cron handler:
 * await enqueueCurrencyRateRefresh(jobs);
 * ```
 *
 * Wiring is contracts-only (`defineJob`/`Jobs` from
 * `@honocube/contracts`), never `@honocube/jobs` — any QueueAdapter
 * transport works, same as email/webhooks jobs.
 */

import {
  defineJob,
  rateDateKey,
  type CurrencyManager,
  type EnqueueResult,
  type JobDefinition,
  type JobRetryPolicy,
  type Jobs,
} from "@honocube/contracts";

/** Job name for rate refresh. Stable wire name — do not rename. */
export const CURRENCY_RATE_REFRESH_JOB_NAME = "currency.refresh-rates";

export interface CurrencyRateRefreshPayload {
  /**
   * Date the refreshed rates take effect (`YYYY-MM-DD`). Default:
   * the day the job runs (UTC). Provider rows carrying their own
   * `effectiveDate` keep it.
   */
  date?: string;
}

export interface CurrencyRateRefreshJobOptions {
  /**
   * Manager with a `rateProvider` configured (persistent manager in
   * production, so refreshed dated rows survive restarts).
   */
  manager: CurrencyManager;
  maxAttempts?: number;
  retryBackoffMs?: number;
}

function retryPolicy(options?: {
  maxAttempts?: number;
  retryBackoffMs?: number;
}): JobRetryPolicy {
  return {
    maxAttempts: options?.maxAttempts ?? 3,
    initialDelayMs: options?.retryBackoffMs ?? 60_000,
    maxDelayMs: 3_600_000,
    backoffMultiplier: 2,
    jitter: "none",
  };
}

/** Producer-side definition (no handler) for enqueueing. */
export function currencyRateRefreshJobDefinition(options?: {
  maxAttempts?: number;
  retryBackoffMs?: number;
}): JobDefinition<
  CurrencyRateRefreshPayload,
  typeof CURRENCY_RATE_REFRESH_JOB_NAME
> {
  return defineJob<
    CurrencyRateRefreshPayload,
    typeof CURRENCY_RATE_REFRESH_JOB_NAME
  >({
    name: CURRENCY_RATE_REFRESH_JOB_NAME,
    description: "Refresh global exchange rates from the configured provider.",
    tenant: "none",
    retry: retryPolicy(options),
  });
}

/** Idempotency key naming one day's refresh. */
export function currencyRateRefreshKey(date?: string): string {
  return `${CURRENCY_RATE_REFRESH_JOB_NAME}:${rateDateKey(date)}`;
}

/** Enqueues one refresh (system job — no tenant stamp). */
export async function enqueueCurrencyRateRefresh(
  jobs: Jobs,
  options?: { date?: string; maxAttempts?: number; retryBackoffMs?: number }
): Promise<EnqueueResult> {
  const date = rateDateKey(options?.date);
  return jobs.enqueue(
    currencyRateRefreshJobDefinition(options),
    { date },
    { idempotencyKey: currencyRateRefreshKey(date) }
  );
}

/**
 * Handler definition to register in the jobs registry/runner.
 * Delegates to `manager.refreshRates()`, which throws honestly
 * when no provider is configured (the job then retries/dead-letters
 * instead of fabricating rates).
 */
export function createCurrencyRateRefreshJob(
  options: CurrencyRateRefreshJobOptions
): JobDefinition<
  CurrencyRateRefreshPayload,
  typeof CURRENCY_RATE_REFRESH_JOB_NAME
> {
  if (!options?.manager || typeof options.manager.refreshRates !== "function") {
    throw new Error(
      "createCurrencyRateRefreshJob: manager is required — pass a currency " +
        "manager configured with a rateProvider (your API key stays in " +
        "your env/secret; Honocube ships no provider)."
    );
  }
  const manager = options.manager;
  return defineJob<
    CurrencyRateRefreshPayload,
    typeof CURRENCY_RATE_REFRESH_JOB_NAME
  >(
    CURRENCY_RATE_REFRESH_JOB_NAME,
    async (payload) => {
      // Provider rows keep their own effectiveDate; undated rows
      // land on the payload date (default today).
      await manager.refreshRates(
        payload?.date !== undefined ? rateDateKey(payload.date) : undefined
      );
    },
    { tenant: "none", retry: retryPolicy(options) }
  );
}
