/**
 * In-memory queue adapter — the explicit dev/test choice. Dispatches
 * in-process through the job runner with the same delay / retry /
 * dead-letter / idempotency semantics as a real transport, driven by
 * an injectable clock + scheduler so tests never sleep.
 *
 * Process-local by definition: jobs are lost on restart and invisible
 * to other instances/isolates. It is tagged as a memory store, so
 * `createJobsPlugin` warns (or refuses, per state policy) when it is
 * mounted under a declared workers/node-multi runtime.
 */

import {
  createJobRegistry,
  jobIdempotencyScopeKey,
  tagMemoryStore,
  type JobDefinition,
  type JobDispatchResult,
  type JobEnvelope,
  type JobIdempotencyStore,
  type JobRegistry,
  type QueueAdapter,
  type QueueSendOptions,
  type QueueSendResult,
} from "@honocube/contracts";
import {
  assertKnownOptions,
  assertRunnerTuning,
  createJobRunner,
  type JobRunner,
  type JobRunnerOptions,
  type JobRunnerTuningOptions,
} from "./runner.js";

/** Timer surface the memory adapter needs; inject a fake in tests. */
export interface MemoryQueueScheduler {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

const defaultScheduler: MemoryQueueScheduler = {
  setTimeout(callback, delayMs) {
    const handle = setTimeout(callback, delayMs) as unknown as {
      unref?: () => void;
    };
    handle.unref?.();
    return handle;
  },
  clearTimeout(handle) {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

export interface MemoryQueueAdapterOptions
  extends Pick<
    JobRunnerOptions,
    "onDeadLetter" | "onResult" | "idempotencyStore" | "unknownJob" | "random"
  > {
  /** Job definitions (or pass `registry`, or let `createJobs` bind one). */
  jobs?: readonly JobDefinition<any, any>[];
  registry?: JobRegistry;
  /** Clock (epoch ms); injectable for tests. Default `Date.now`. */
  now?: () => number;
  /** Scheduler; injectable for tests. Default global timers. */
  scheduler?: MemoryQueueScheduler;
  /** Max handlers running at once. Default 1 (in-order, test-friendly). */
  concurrency?: number;
  /**
   * How long an idempotency key dedupes repeat enqueues, ms.
   * Default 24h. After it expires the same key may enqueue again.
   */
  idempotencyTtlMs?: number;
}

export interface MemoryQueueAdapter extends QueueAdapter {
  readonly name: "memory";
  /**
   * Binds the registry the adapter dispatches against. `createJobs`
   * calls this automatically; call it yourself when using the adapter
   * standalone. Jobs enqueued before binding are held, not dropped.
   */
  bindRegistry(registry: JobRegistry): void;
  /**
   * Binds the registry plus runner tuning (`onDeadLetter`,
   * `idempotencyStore`, `unknownJob`, …). `createJobs` calls this
   * with its own runner options so they reach the in-process
   * consumer instead of silently applying only to `jobs.runner`.
   * Tuning also set on the adapter itself must agree: callbacks
   * compose, conflicting store/unknownJob/random values throw.
   */
  bindRunner(registry: JobRegistry, tuning?: JobRunnerTuningOptions): void;
  /** Jobs scheduled + ready + in flight. */
  pending(): number;
  /** Dead-lettered outcomes, in order (also sent to `onDeadLetter`). */
  readonly deadLetters: readonly JobDispatchResult[];
  /** Resolves when nothing is scheduled, ready or in flight. */
  drain(): Promise<void>;
  /** Drops scheduled/ready jobs and clears timers (in-flight finishes). */
  stop(): void;
}

interface Entry {
  envelope: JobEnvelope<any>;
  dueAt: number;
  timer?: unknown;
}

export function createMemoryQueueAdapter(
  options: MemoryQueueAdapterOptions = {}
): MemoryQueueAdapter {
  assertKnownOptions("createMemoryQueueAdapter", options, [
    "jobs",
    "registry",
    "now",
    "scheduler",
    "concurrency",
    "idempotencyTtlMs",
    "onDeadLetter",
    "onResult",
    "idempotencyStore",
    "unknownJob",
    "random",
  ]);
  assertRunnerTuning("createMemoryQueueAdapter", options);
  if (options.registry && options.jobs) {
    throw new Error(
      "createMemoryQueueAdapter: pass either registry or jobs, not both — one of them would be silently ignored."
    );
  }
  const now = options.now ?? Date.now;
  const scheduler = options.scheduler ?? defaultScheduler;
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 1));
  const idempotencyTtlMs = options.idempotencyTtlMs ?? 24 * 60 * 60 * 1000;

  let registry: JobRegistry | undefined =
    options.registry ??
    (options.jobs ? createJobRegistry(options.jobs) : undefined);
  let runner: JobRunner | undefined;
  let boundTuning: JobRunnerTuningOptions = {};
  const scheduled = new Set<Entry>();
  const ready: Entry[] = [];
  const deadLetters: JobDispatchResult[] = [];
  const dedupe = new Map<string, { id: string; expiresAt: number }>();
  const drainWaiters: (() => void)[] = [];
  let inFlight = 0;
  let stopped = false;

  // Adapter-level tuning and createJobs-bound tuning compose:
  // callbacks both run (same reference once), single-value options
  // must agree or bindRunner already threw.
  const composeCallback = (
    a?: (result: JobDispatchResult) => void | Promise<void>,
    b?: (result: JobDispatchResult) => void | Promise<void>
  ) => {
    if (!a) return b;
    if (!b || a === b) return a;
    return async (result: JobDispatchResult) => {
      await a(result);
      await b(result);
    };
  };

  const runnerFor = (): JobRunner => {
    if (!runner) {
      const onDeadLetter = composeCallback(options.onDeadLetter, boundTuning.onDeadLetter);
      runner = createJobRunner({
        registry: registry!,
        onDeadLetter: async (result) => {
          deadLetters.push(result);
          await onDeadLetter?.(result);
        },
        onResult: composeCallback(options.onResult, boundTuning.onResult),
        idempotencyStore: boundTuning.idempotencyStore ?? options.idempotencyStore,
        unknownJob: boundTuning.unknownJob ?? options.unknownJob,
        random: boundTuning.random ?? options.random,
      });
    }
    return runner;
  };

  const bindRunner = (bound: JobRegistry, tuning: JobRunnerTuningOptions = {}) => {
    assertKnownOptions("memory adapter bindRunner", tuning, [
      "onDeadLetter", "onResult", "idempotencyStore", "unknownJob", "random",
    ]);
    assertRunnerTuning("memory adapter bindRunner", tuning);
    for (const key of ["idempotencyStore", "unknownJob", "random"] as const) {
      const existing = boundTuning[key] ?? options[key];
      if (tuning[key] !== undefined && existing !== undefined && tuning[key] !== existing) {
        throw new Error(
          `createJobs: runner option "${key}" is set both on the memory adapter ` +
            `and on createJobs with different values; set it in one place so the ` +
            `consumer behaviour is unambiguous.`
        );
      }
    }
    boundTuning = { ...boundTuning, ...tuning };
    registry = bound;
    runner = undefined;
    for (const entry of scheduled) {
      if (entry.timer === undefined) arm(entry);
    }
    pump();
  };

  const checkDrain = () => {
    if (scheduled.size === 0 && ready.length === 0 && inFlight === 0) {
      for (const resolve of drainWaiters.splice(0)) resolve();
    }
  };

  const pump = () => {
    while (!stopped && registry && inFlight < concurrency && ready.length > 0) {
      const entry = ready.shift()!;
      inFlight += 1;
      void (async () => {
        try {
          await runnerFor().dispatch({
            body: entry.envelope,
            attempts: entry.envelope.attempt,
            ack: () => undefined,
            retry: ({ delayMs = 0 } = {}) => {
              // Redelivery is a new scheduled entry with attempt + 1;
              // the runner already applied the backoff policy.
              schedule(
                { ...entry.envelope, attempt: entry.envelope.attempt + 1 },
                delayMs
              );
            },
          });
        } finally {
          inFlight -= 1;
          pump();
          checkDrain();
        }
      })();
    }
    checkDrain();
  };

  const schedule = (envelope: JobEnvelope<any>, delayMs: number) => {
    const entry: Entry = { envelope, dueAt: now() + Math.max(0, delayMs) };
    scheduled.add(entry);
    arm(entry);
  };

  const arm = (entry: Entry) => {
    if (!registry || stopped) return; // held until bound (see bindRegistry)
    const delayMs = Math.max(0, entry.dueAt - now());
    entry.timer = scheduler.setTimeout(() => {
      scheduled.delete(entry);
      ready.push(entry);
      pump();
    }, delayMs);
  };

  const adapter: MemoryQueueAdapter = {
    name: "memory",

    async send(envelope, sendOptions: QueueSendOptions): Promise<QueueSendResult> {
      if (stopped) {
        throw new Error(`Memory queue adapter is stopped; job "${envelope.name}" was not enqueued.`);
      }
      const scopeKey = jobIdempotencyScopeKey(envelope);
      if (scopeKey !== undefined) {
        const existing = dedupe.get(scopeKey);
        if (existing && existing.expiresAt > now()) {
          return { id: existing.id, deduplicated: true };
        }
        dedupe.set(scopeKey, {
          id: envelope.id,
          expiresAt: now() + idempotencyTtlMs,
        });
      }
      schedule(envelope, sendOptions.delayMs);
      return { id: envelope.id };
    },

    async sendBatch(entries) {
      const results: QueueSendResult[] = [];
      for (const entry of entries) {
        results.push(await adapter.send(entry.envelope, { delayMs: entry.delayMs }));
      }
      return results;
    },

    bindRegistry(bound) {
      bindRunner(bound);
    },

    bindRunner,

    pending: () => scheduled.size + ready.length + inFlight,
    deadLetters,

    drain() {
      if (scheduled.size === 0 && ready.length === 0 && inFlight === 0) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => drainWaiters.push(resolve));
    },

    stop() {
      stopped = true;
      for (const entry of scheduled) {
        if (entry.timer !== undefined) scheduler.clearTimeout(entry.timer);
      }
      scheduled.clear();
      ready.length = 0;
      checkDrain();
    },
  };

  return tagMemoryStore(adapter, "jobs.queue");
}

export interface MemoryJobIdempotencyStoreOptions {
  /** Clock (epoch ms); injectable for tests. Default `Date.now`. */
  now?: () => number;
  /** Claim lifetime, ms. Default 24h. */
  ttlMs?: number;
}

/**
 * In-memory dispatch-side dedupe store for the runner. Process-local:
 * right for dev/tests and single-process deployments; on Cloudflare
 * Queues back `JobIdempotencyStore` with KV/D1/a Durable Object
 * instead (see the jobs guide).
 */
export function createMemoryJobIdempotencyStore(
  options: MemoryJobIdempotencyStoreOptions = {}
): JobIdempotencyStore & { clear(): void } {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? 24 * 60 * 60 * 1000;
  const claims = new Map<string, number>();
  const store = {
    claim(key: string): boolean {
      const expiresAt = claims.get(key);
      if (expiresAt !== undefined && expiresAt > now()) return false;
      claims.set(key, now() + ttlMs);
      return true;
    },
    release(key: string): void {
      claims.delete(key);
    },
    clear(): void {
      claims.clear();
    },
  };
  return tagMemoryStore(store, "jobs.idempotency");
}
