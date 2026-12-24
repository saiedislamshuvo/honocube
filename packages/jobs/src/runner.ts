/**
 * Job runner — the consumer side. Feeds one delivery (or a batch) to
 * the registered handler and maps the outcome onto the transport's
 * ack/retry exactly once:
 *
 * - handler resolves            → ack, `"completed"`
 * - handler throws, attempts left → retry after backoff, `"retry"`
 * - handler throws non-retryable / attempts exhausted → ack,
 *   `"dead-letter"` (+ `onDeadLetter` callback; acking is deliberate —
 *   the transport must not redeliver a job the runner has given up on,
 *   so forwarding to a dead-letter queue is the callback's job)
 * - unknown job / handler-less definition → ack, `"dead-letter"`
 *   (`unknownJob: "retry"` opts into redelivery for deploy skew, still
 *   bounded by the envelope's attempt budget)
 * - malformed envelope → ack, `"dead-letter"` (it will not heal)
 * - tenant-required job with no tenant stamp → ack, `"dead-letter"`;
 *   the handler never runs unstamped (fail closed)
 * - idempotency key already claimed → ack, `"duplicate"`
 *
 * Delivery is at-least-once: if `ack` itself fails the dispatch throws
 * and the transport redelivers, so handlers must be idempotent.
 */

import {
  isJobError,
  jobIdempotencyScopeKey,
  jobRetryDelayMs,
  parseJobEnvelope,
  createJobRegistry,
  type JobDefinition,
  type JobDelivery,
  type JobDispatchResult,
  type JobEnvelope,
  type JobIdempotencyStore,
  type JobRegistry,
} from "@honocube/contracts";

export interface JobRunnerOptions {
  /** Registry to dispatch against. Or pass `jobs` and one is built. */
  registry?: JobRegistry;
  /** Job definitions to register (ignored when `registry` is given). */
  jobs?: readonly JobDefinition<any, any>[];
  /**
   * Called for every dead-lettered job, after the ack. Forward to a
   * dead-letter queue / alert here. Errors thrown by the callback are
   * swallowed so one bad callback cannot break a batch.
   */
  onDeadLetter?: (result: JobDispatchResult) => void | Promise<void>;
  /** Called for every dispatch outcome (metrics/logging). Errors swallowed. */
  onResult?: (result: JobDispatchResult) => void | Promise<void>;
  /**
   * Dispatch-side dedupe. Without it, duplicate deliveries re-run the
   * handler (at-least-once); with it, a claimed idempotency key acks
   * later deliveries as `"duplicate"`. See `JobIdempotencyStore`.
   */
  idempotencyStore?: JobIdempotencyStore;
  /**
   * Unknown job handling. Default `"dead-letter"`. `"retry"` redelivers
   * with backoff until the attempt budget runs out — useful while a
   * consumer deploy that registers the job is still rolling out.
   */
  unknownJob?: "dead-letter" | "retry";
  /** Jitter source for backoff delays; injectable for tests. */
  random?: () => number;
}

/**
 * The runner options that tune dispatch behaviour (everything except
 * the registry/jobs themselves). `createJobs` accepts these and wires
 * them into the consumer it can reach — the in-memory adapter's
 * in-process dispatch, and the client's own `runner`/`dispatch`
 * (which `createCloudflareQueueHandler(jobs)` consumes). They are
 * never silently dropped: an adapter that cannot receive them makes
 * `createJobs` throw instead.
 */
export type JobRunnerTuningOptions = Pick<
  JobRunnerOptions,
  "onDeadLetter" | "onResult" | "idempotencyStore" | "unknownJob" | "random"
>;

export const JOB_RUNNER_TUNING_KEYS = [
  "onDeadLetter",
  "onResult",
  "idempotencyStore",
  "unknownJob",
  "random",
] as const;

/** Fail loud on unknown option keys — a typo must not silently no-op. */
export function assertKnownOptions(
  owner: string,
  options: object | undefined,
  known: readonly string[]
): void {
  if (!options) return;
  const unknown = Object.keys(options).filter((key) => !known.includes(key));
  if (unknown.length > 0) {
    throw new Error(
      `${owner}: unknown option${unknown.length > 1 ? "s" : ""} ${unknown
        .map((key) => `"${key}"`)
        .join(", ")}. Valid options: ${known.join(", ")}.`
    );
  }
}

/**
 * Validates tuning option shapes/values. Unknown-key checking is the
 * caller's job (it knows its full option list); this only checks the
 * tuning values themselves.
 */
export function assertRunnerTuning(owner: string, tuning: JobRunnerTuningOptions): void {
  if (
    tuning.unknownJob !== undefined &&
    tuning.unknownJob !== "dead-letter" &&
    tuning.unknownJob !== "retry"
  ) {
    throw new Error(
      `${owner}: unknownJob must be "dead-letter" or "retry", got ${JSON.stringify(tuning.unknownJob)}.`
    );
  }
  for (const key of ["onDeadLetter", "onResult", "random"] as const) {
    if (tuning[key] !== undefined && typeof tuning[key] !== "function") {
      throw new Error(`${owner}: ${key} must be a function.`);
    }
  }
  if (
    tuning.idempotencyStore !== undefined &&
    typeof tuning.idempotencyStore?.claim !== "function"
  ) {
    throw new Error(`${owner}: idempotencyStore must implement claim(key).`);
  }
}

export interface JobRunner {
  readonly registry: JobRegistry;
  dispatch(delivery: JobDelivery): Promise<JobDispatchResult>;
  /** Dispatches a batch concurrently; outcomes align by index. */
  dispatchBatch(
    deliveries: readonly JobDelivery[]
  ): Promise<JobDispatchResult[]>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createJobRunner(options: JobRunnerOptions = {}): JobRunner {
  assertKnownOptions("createJobRunner", options, [
    "registry",
    "jobs",
    ...JOB_RUNNER_TUNING_KEYS,
  ]);
  assertRunnerTuning("createJobRunner", options);
  if (options.registry && options.jobs) {
    throw new Error(
      "createJobRunner: pass either registry or jobs, not both — one of them would be silently ignored."
    );
  }
  const registry = options.registry ?? createJobRegistry(options.jobs ?? []);
  const random = options.random ?? Math.random;

  const emit = async (result: JobDispatchResult): Promise<JobDispatchResult> => {
    try {
      if (result.status === "dead-letter") await options.onDeadLetter?.(result);
      await options.onResult?.(result);
    } catch {
      // Callbacks observe; they must not break dispatch or a batch.
    }
    return result;
  };

  const dispatch = async (delivery: JobDelivery): Promise<JobDispatchResult> => {
    let envelope: JobEnvelope<any>;
    try {
      envelope = parseJobEnvelope(delivery.body);
    } catch (error) {
      await delivery.ack();
      return emit({
        status: "dead-letter",
        reason: "invalid-envelope",
        attempt: Math.max(1, delivery.attempts ?? 1),
        error: errorMessage(error),
      });
    }

    const attempt = Math.max(envelope.attempt, delivery.attempts ?? 1);
    const base = {
      jobId: envelope.id,
      name: envelope.name,
      ...(envelope.tenantId !== undefined ? { tenantId: envelope.tenantId } : {}),
      attempt,
      maxAttempts: envelope.maxAttempts,
      envelope: { ...envelope, attempt },
    };

    const definition = registry.get(envelope.name);
    if (!definition?.handler) {
      const error = definition
        ? `Job "${envelope.name}" is registered without a handler in this process.`
        : `Unknown job "${envelope.name}": no handler is registered under that name.`;
      if (options.unknownJob === "retry" && attempt < envelope.maxAttempts) {
        const delayMs = jobRetryDelayMs(envelope.retry, attempt, random);
        await delivery.retry({ delayMs });
        return emit({ ...base, status: "retry", delayMs, error });
      }
      await delivery.ack();
      return emit({ ...base, status: "dead-letter", reason: "unknown-job", error });
    }

    // Tenant fail-closed, both directions: a required job never runs
    // unstamped, and a system job never runs carrying a tenant stamp
    // it was defined to ignore.
    const tenantMode = definition.tenant ?? "required";
    if (tenantMode === "required" && envelope.tenantId === undefined) {
      await delivery.ack();
      return emit({
        ...base,
        status: "dead-letter",
        reason: "tenant-required",
        error:
          `Job "${envelope.name}" requires a tenant but the envelope carries none; ` +
          `refusing to run it unstamped.`,
      });
    }
    if (tenantMode === "none" && envelope.tenantId !== undefined) {
      await delivery.ack();
      return emit({
        ...base,
        status: "dead-letter",
        reason: "tenant-required",
        error:
          `Job "${envelope.name}" is tenant: "none" but the envelope is stamped ` +
          `for tenant "${envelope.tenantId}"; refusing to run it.`,
      });
    }

    const scopeKey = jobIdempotencyScopeKey(envelope);
    let claimed = false;
    if (scopeKey !== undefined && options.idempotencyStore) {
      try {
        claimed = await options.idempotencyStore.claim(scopeKey);
      } catch (error) {
        // Dedupe store down: do not run unguarded, do not ack away.
        if (attempt < envelope.maxAttempts) {
          const delayMs = jobRetryDelayMs(envelope.retry, attempt, random);
          await delivery.retry({ delayMs });
          return emit({ ...base, status: "retry", delayMs, error: errorMessage(error) });
        }
        await delivery.ack();
        return emit({
          ...base,
          status: "dead-letter",
          reason: "max-attempts",
          error: errorMessage(error),
        });
      }
      if (!claimed) {
        await delivery.ack();
        return emit({ ...base, status: "duplicate" });
      }
    }

    try {
      await definition.handler(envelope.payload, {
        jobId: envelope.id,
        name: envelope.name,
        attempt,
        maxAttempts: envelope.maxAttempts,
        ...(envelope.tenantId !== undefined ? { tenantId: envelope.tenantId } : {}),
        context: envelope.context,
        ...(envelope.idempotencyKey !== undefined
          ? { idempotencyKey: envelope.idempotencyKey }
          : {}),
        enqueuedAt: envelope.enqueuedAt,
        ...(envelope.runAt !== undefined ? { runAt: envelope.runAt } : {}),
      });
    } catch (error) {
      const retryable = !isJobError(error) || error.retryable;
      if (retryable && attempt < envelope.maxAttempts) {
        // Release the dedupe claim so the scheduled retry can run.
        if (claimed && scopeKey !== undefined) {
          try {
            await options.idempotencyStore?.release?.(scopeKey);
          } catch {
            // A stuck claim would ack the retry as duplicate; surface
            // nothing here — the store's TTL is the backstop.
          }
        }
        const delayMs = jobRetryDelayMs(envelope.retry, attempt, random);
        await delivery.retry({ delayMs });
        return emit({ ...base, status: "retry", delayMs, error: errorMessage(error) });
      }
      await delivery.ack();
      return emit({
        ...base,
        status: "dead-letter",
        reason: retryable ? "max-attempts" : "non-retryable",
        error: errorMessage(error),
      });
    }

    await delivery.ack();
    return emit({ ...base, status: "completed" });
  };

  return {
    registry,
    dispatch,
    dispatchBatch: (deliveries) => Promise.all(deliveries.map(dispatch)),
  };
}
