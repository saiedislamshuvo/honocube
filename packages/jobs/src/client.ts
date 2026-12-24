/**
 * `createJobs` — the enqueue-side client. Validates tenant, payload and
 * schedule (via contracts `createJobEnvelope`) before the adapter is
 * touched, so a rejected enqueue never reaches the transport.
 */

import {
  createJobEnvelope,
  createJobRegistry,
  type EnqueueBatchItem,
  type EnqueueOptions,
  type EnqueueResult,
  type JobDefinition,
  type JobRegistry,
  type Jobs,
  type PluginTenancyOptions,
  type QueueAdapter,
} from "@honocube/contracts";
import {
  assertKnownOptions,
  createJobRunner,
  JOB_RUNNER_TUNING_KEYS,
  type JobRunner,
  type JobRunnerTuningOptions,
} from "./runner.js";

/**
 * Runner tuning (`onDeadLetter`, `onResult`, `idempotencyStore`,
 * `unknownJob`, `random`) given here reaches the consumer:
 * the in-memory adapter's in-process dispatch (bound automatically),
 * and this client's `runner`/`dispatch` — which is what
 * `createCloudflareQueueHandler(jobs)` and custom-transport
 * consumers should dispatch through. An adapter that can bind a
 * registry but cannot receive tuning makes `createJobs` throw
 * rather than silently dropping the options.
 */
export interface CreateJobsOptions extends JobRunnerTuningOptions {
  /**
   * Queue transport — required; there is no implicit in-memory default.
   * Pass `createCloudflareQueueAdapter(env.JOBS)`,
   * `createMemoryQueueAdapter()` as the explicit dev/test choice, or
   * your own `QueueAdapter` (Redis/Kafka/…).
   */
  adapter: QueueAdapter;
  /** Job definitions, registered once for all tenants. */
  jobs?: readonly JobDefinition<any, any>[];
  /** Pre-built registry (instead of `jobs`). */
  registry?: JobRegistry;
  /**
   * Tenancy. Default multi: tenant-required jobs must be enqueued with
   * a resolved tenant. `{ mode: "single" }` stamps the single-tenant
   * bucket for single-tenant deployments.
   */
  tenancy?: PluginTenancyOptions;
  /** Clock override (epoch ms), for tests. */
  now?: () => number;
}

/** The client `createJobs` returns: enqueue side + a bound runner. */
export interface JobsClient extends Jobs {
  readonly runner: JobRunner;
  dispatch: JobRunner["dispatch"];
  dispatchBatch: JobRunner["dispatchBatch"];
}

export function createJobs(options: CreateJobsOptions): JobsClient {
  assertKnownOptions("createJobs", options, [
    "adapter",
    "jobs",
    "registry",
    "tenancy",
    "now",
    ...JOB_RUNNER_TUNING_KEYS,
  ]);
  if (options?.registry && options?.jobs) {
    throw new Error(
      "createJobs: pass either registry or jobs, not both — one of them would be silently ignored."
    );
  }
  if (!options?.adapter || typeof options.adapter.send !== "function") {
    throw new Error(
      `createJobs: adapter is required — there is no implicit in-memory default. ` +
        `Pass createCloudflareQueueAdapter(queueBinding), ` +
        `createMemoryQueueAdapter() as the explicit dev/test choice, or your own QueueAdapter.`
    );
  }
  const adapter = options.adapter;
  const registry = options.registry ?? createJobRegistry(options.jobs ?? []);
  const runner = createJobRunner({
    registry,
    onDeadLetter: options.onDeadLetter,
    onResult: options.onResult,
    idempotencyStore: options.idempotencyStore,
    unknownJob: options.unknownJob,
    random: options.random,
  });

  // The in-memory adapter dispatches in-process; hand it the registry
  // AND the runner tuning so enqueue → handler works with the
  // dead-letter/dedupe behaviour configured here, not just on
  // `jobs.runner`. An adapter that binds a registry but cannot
  // receive tuning would silently drop those options — fail loud.
  // Other adapters consume through their transport's own handler
  // surface, dispatching through this client's runner (Cloudflare:
  // `createCloudflareQueueHandler(jobs)`).
  const tuning: JobRunnerTuningOptions = {
    onDeadLetter: options.onDeadLetter,
    onResult: options.onResult,
    idempotencyStore: options.idempotencyStore,
    unknownJob: options.unknownJob,
    random: options.random,
  };
  const hasTuning = JOB_RUNNER_TUNING_KEYS.some((key) => tuning[key] !== undefined);
  const bindable = adapter as QueueAdapter & {
    bindRegistry?: (registry: JobRegistry) => void;
    bindRunner?: (registry: JobRegistry, tuning: JobRunnerTuningOptions) => void;
  };
  if (bindable.bindRunner) {
    bindable.bindRunner(registry, tuning);
  } else if (bindable.bindRegistry) {
    if (hasTuning) {
      throw new Error(
        `createJobs: adapter "${adapter.name}" binds a registry but cannot receive ` +
          `runner options (onDeadLetter/idempotencyStore/unknownJob/…), so they ` +
          `would silently not reach its consumer. Pass them to the adapter/consumer ` +
          `directly, or use an adapter with bindRunner (the in-memory adapter has one).`
      );
    }
    bindable.bindRegistry(registry);
  }

  const build = (item: EnqueueBatchItem<any>) => {
    // A bare name resolves through the registry when possible, so the
    // definition's tenant/retry rules apply; an unregistered name is
    // still enqueueable (producer-only process) under the fail-closed
    // defaults, and dead-letters as unknown if no consumer knows it.
    const definition =
      typeof item.job === "string" ? (registry.get(item.job) ?? item.job) : item.job;
    return createJobEnvelope(definition, item.payload, {
      ...item.options,
      tenancy: options.tenancy,
      now: options.now?.(),
    });
  };

  const toResult = (
    envelope: ReturnType<typeof build>["envelope"],
    sent: { id: string; deduplicated?: boolean }
  ): EnqueueResult => ({
    id: sent.id,
    name: envelope.name,
    ...(envelope.tenantId !== undefined ? { tenantId: envelope.tenantId } : {}),
    ...(envelope.runAt !== undefined ? { runAt: envelope.runAt } : {}),
    ...(sent.deduplicated ? { deduplicated: true } : {}),
  });

  const enqueue = (async (
    job: JobDefinition<any, any> | string,
    payload: unknown,
    enqueueOptions?: EnqueueOptions
  ): Promise<EnqueueResult> => {
    const { envelope, delayMs } = build({ job, payload, options: enqueueOptions });
    const sent = await adapter.send(envelope, { delayMs });
    return toResult(envelope, sent);
  }) as JobsClient["enqueue"];

  const enqueueBatch = async (
    items: readonly EnqueueBatchItem<any>[]
  ): Promise<EnqueueResult[]> => {
    // Validate every item before sending any: a batch never half-lands
    // because item 3 had no tenant.
    const built = items.map(build);
    if (built.length === 0) return [];
    const sent = adapter.sendBatch
      ? await adapter.sendBatch(
          built.map(({ envelope, delayMs }) => ({ envelope, delayMs }))
        )
      : await Promise.all(
          built.map(({ envelope, delayMs }) => adapter.send(envelope, { delayMs }))
        );
    if (sent.length !== built.length) {
      throw new Error(
        `QueueAdapter "${adapter.name}" sendBatch returned ${sent.length} results for ${built.length} jobs.`
      );
    }
    return built.map(({ envelope }, index) => toResult(envelope, sent[index]!));
  };

  return {
    adapter,
    registry,
    runner,
    enqueue,
    enqueueBatch,
    dispatch: runner.dispatch,
    dispatchBatch: runner.dispatchBatch,
  };
}
