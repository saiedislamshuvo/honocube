/**
 * Fail-fast defaults for process-local state (P0.6).
 *
 * Several Honocube concerns (rate limiting, idempotency, the realtime
 * event bus, plugin stores) can run on an in-memory store. That is
 * correct on a single long-lived process and silently wrong everywhere
 * else: on Cloudflare Workers each isolate has its own map, and behind
 * more than one Node instance each instance counts/records/replays
 * independently and loses everything on restart.
 *
 * The deployment shape cannot be sniffed reliably (a Worker isolate and
 * a Node process look alike from inside, and guessing wrong either
 * breaks working single-instance apps or keeps the silent failure), so
 * the operator declares it: `runtime: "node-single" | "node-multi" |
 * "workers"` on the app (threaded to plugins via `PluginContext`), or
 * per plugin/engine factory for standalone use.
 *
 * Policy, in one place so every concern behaves identically:
 *
 * - Undeclared runtime: warn once per concern (stable code), never
 *   throw. Existing deployments keep working; the warning names the
 *   declaration that silences it. (Decision: warn-only.)
 * - Declared `"node-single"`: memory is the correct store — silent.
 * - Declared `"workers"` / `"node-multi"` with an *implicit* memory
 *   default (the framework chose it because no store was passed):
 *   throw at startup, naming the concern and the opt-out. Nobody chose
 *   this state; failing fast beats silently splitting it.
 * - An *explicitly passed* memory store (tagged by its `createMemory*`
 *   factory) is a deliberate choice: allowed on every runtime, with a
 *   warning, because the operator may know the concern is best-effort.
 * - `state: { memoryStores: "allow" }` is the explicit opt-out: no
 *   warning, no throw. `"warn"` downgrades every throw to a warning.
 *   `"throw"` refuses any memory store, explicit or implicit, on any
 *   runtime (strict deployments / CI).
 *
 * Tagging is by a `Symbol.for` marker so a store created by one copy of
 * the contracts package is still recognised by another. Untagged
 * explicit stores are assumed shared/persistent — the framework cannot
 * inspect a port implementation, and must not guess.
 */

/** Declared deployment shape. Never sniffed; see module doc. */
export type RuntimeKind = "node-single" | "node-multi" | "workers";

/** How process-local stores are treated; see module doc. */
export type MemoryStorePolicy = "allow" | "warn" | "throw";

/** App/plugin state policy (`createApp({ state: { memoryStores } })`). */
export interface RuntimeStateConfig {
  memoryStores?: MemoryStorePolicy;
}

/** Whether the framework defaulted to memory or the operator chose it. */
export type MemoryStoreSource = "implicit" | "explicit";

export interface MemoryStoreTag {
  concern: string;
  source: MemoryStoreSource;
}

/** Marker set by `createMemory*` factories on the stores they return. */
export const MEMORY_STORE_TAG: unique symbol = Symbol.for(
  "honocube.memoryStore"
) as never;

/**
 * Tags a store/manager/bus as process-local so `assertStoreChoice` can
 * recognise it when it is passed explicitly. `source` defaults to
 * `"explicit"` (a factory call in operator code); framework code that
 * creates a default internally re-tags it `"implicit"`. Returns the
 * same object. A frozen object is returned untagged rather than
 * throwing — tagging must never break store creation.
 */
export function tagMemoryStore<T>(
  store: T,
  concern: string,
  source: MemoryStoreSource = "explicit"
): T {
  if (store && (typeof store === "object" || typeof store === "function")) {
    try {
      Object.defineProperty(store, MEMORY_STORE_TAG, {
        value: { concern, source } satisfies MemoryStoreTag,
        enumerable: false,
        configurable: true,
        writable: true,
      });
    } catch {
      // Frozen/sealed store: leave untagged (assumed shared).
    }
  }
  return store;
}

/** The memory tag on a store, if it carries one. */
export function memoryStoreTag(store: unknown): MemoryStoreTag | undefined {
  if (!store || (typeof store !== "object" && typeof store !== "function")) {
    return undefined;
  }
  const tag = (store as Record<symbol, unknown>)[MEMORY_STORE_TAG];
  return tag && typeof tag === "object"
    ? (tag as MemoryStoreTag)
    : undefined;
}

/** True when a store is a tagged process-local (in-memory) store. */
export function isMemoryStore(store: unknown): boolean {
  return memoryStoreTag(store) !== undefined;
}

/** Stable warning/error code for a concern, e.g. `HONOCUBE_MEMORY_STORE_RATE_LIMIT`. */
export function memoryStoreCode(concern: string): string {
  return `HONOCUBE_MEMORY_STORE_${concern
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")}`;
}

/** Startup refusal for a memory store the declared runtime cannot honour. */
export class MemoryStoreError extends Error {
  readonly code: string;
  readonly concern: string;
  constructor(concern: string, message: string) {
    super(message);
    this.name = "MemoryStoreError";
    this.concern = concern;
    this.code = memoryStoreCode(concern);
  }
}

const warnedConcerns = new Set<string>();

/**
 * Clears the warn-once registry. For tests and for hosts that assemble
 * several independent apps in one process and want each to warn.
 */
export function resetMemoryStoreWarnings(): void {
  warnedConcerns.clear();
}

function warnOnce(
  code: string,
  message: string,
  warn?: (message: string) => void
): void {
  if (warnedConcerns.has(code)) return;
  warnedConcerns.add(code);
  if (warn) warn(message);
  else console.warn(message);
}

const RUNTIMES: readonly string[] = ["node-single", "node-multi", "workers"];
const POLICIES: readonly string[] = ["allow", "warn", "throw"];

function assertValidRuntime(runtime: RuntimeKind | undefined): void {
  if (runtime !== undefined && !RUNTIMES.includes(runtime)) {
    throw new Error(
      `Invalid runtime ${JSON.stringify(runtime)}: expected "node-single", ` +
        `"node-multi" or "workers". Honocube does not sniff the runtime; ` +
        `declare the deployment shape explicitly.`
    );
  }
}

function assertValidPolicy(policy: MemoryStorePolicy | undefined): void {
  if (policy !== undefined && !POLICIES.includes(policy)) {
    throw new Error(
      `Invalid state.memoryStores ${JSON.stringify(policy)}: expected ` +
        `"allow", "warn" or "throw".`
    );
  }
}

/**
 * Validates a declared runtime/state pair even when no memory-store
 * concern is in play, so a typo'd runtime fails at startup instead of
 * silently behaving as undeclared.
 */
export function assertRuntimeConfig(
  runtime?: RuntimeKind,
  state?: RuntimeStateConfig
): void {
  assertValidRuntime(runtime);
  assertValidPolicy(state?.memoryStores);
}

export interface AssertStoreChoiceOptions {
  /** Stable concern name, e.g. "rate-limit", "webhooks.outbox-store". */
  concern: string;
  /**
   * The store that will be used. Omit when asserting an implicit
   * default that has not been created yet. An untagged explicit store
   * is assumed shared/persistent and always passes.
   */
  store?: unknown;
  /** Defaults to the store's tag source, else "explicit" when a store
   * is given and "implicit" when it is not. */
  source?: MemoryStoreSource;
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
  /** Shorthand for `state.memoryStores`. */
  policy?: MemoryStorePolicy;
  /** Warning sink; defaults to `console.warn`. Called at most once
   * per concern per process. */
  warn?: (message: string) => void;
  /** Concern-specific guidance appended to the message, e.g. which
   * option passes a shared store. */
  guidance?: string;
}

/**
 * Applies the module-doc policy to one store choice. Throws
 * `MemoryStoreError` (with a stable `code`) for an implicit memory
 * default under a declared multi-instance runtime, or for any memory
 * store under `memoryStores: "throw"`. Otherwise warns once per
 * concern where the policy requires it and returns.
 */
export function assertStoreChoice(options: AssertStoreChoiceOptions): void {
  const { concern } = options;
  assertValidRuntime(options.runtime);
  const policy = options.policy ?? options.state?.memoryStores;
  assertValidPolicy(policy);
  if (policy === "allow") return;

  const tag = memoryStoreTag(options.store);
  const isMemory = options.store === undefined ? true : tag !== undefined;
  if (!isMemory) return;
  const source: MemoryStoreSource =
    options.source ?? tag?.source ?? (options.store === undefined ? "implicit" : "explicit");
  const runtime = options.runtime;
  const code = memoryStoreCode(concern);
  const guidance = options.guidance ? ` ${options.guidance}` : "";
  const optOut =
    `Pass a shared/persistent store for ${concern}, declare ` +
    `runtime: "node-single" if this really is one long-lived process, ` +
    `or opt out explicitly with state: { memoryStores: "allow" }.`;

  const mustThrow =
    policy === "throw" ||
    (policy === undefined &&
      source === "implicit" &&
      (runtime === "workers" || runtime === "node-multi"));
  if (mustThrow) {
    throw new MemoryStoreError(
      concern,
      `[${code}] ${concern} would use an in-memory store, which is not ` +
        `shared across ${runtime === "workers" ? "Worker isolates" : "instances"} ` +
        `and is lost on restart` +
        (source === "implicit"
          ? ` — and no store was passed, so this default was chosen for you. ` +
            `Refusing to start with silently split state. `
          : `. Refusing to start under state: { memoryStores: "throw" }. `) +
        `${optOut}${guidance}`
    );
  }

  // Declared single process: memory is correct, stay silent (unless
  // the operator explicitly asked to be warned).
  if (runtime === "node-single" && policy === undefined) return;

  warnOnce(
    code,
    `[${code}] ${concern} is using an in-memory store: state is ` +
      `process-local, not shared across instances/isolates, and lost on ` +
      `restart. ` +
      (runtime === undefined
        ? `No runtime is declared, so this is warn-only; declare ` +
          `runtime: "node-single" | "node-multi" | "workers" to make ` +
          `implicit memory defaults fail fast where they cannot work. `
        : source === "explicit"
          ? `The memory store was passed explicitly, so it is allowed; ` +
            `this warning is the record that the choice was deliberate. `
          : ``) +
      `${optOut}${guidance}`,
    options.warn
  );
}

export interface AssertNonAtomicStrategyOptions {
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
  policy?: MemoryStorePolicy;
  warn?: (message: string) => void;
}

/**
 * `strategy: "none"` runs multi-statement writes with no transaction
 * and no driver batch: a failure midway leaves a partial write. It
 * warns on every runtime and throws under a declared
 * workers/node-multi runtime unless explicitly allowed with
 * `state: { memoryStores: "allow" }` (a `"warn"` policy does not
 * authorise it there). `"throw"` refuses it everywhere.
 */
export function assertNonAtomicStrategy(
  options: AssertNonAtomicStrategyOptions = {}
): void {
  assertValidRuntime(options.runtime);
  const policy = options.policy ?? options.state?.memoryStores;
  assertValidPolicy(policy);
  if (policy === "allow") return;
  const code = "HONOCUBE_STRATEGY_NONE";
  const runtime = options.runtime;
  if (
    policy === "throw" ||
    runtime === "workers" ||
    runtime === "node-multi"
  ) {
    const error = new MemoryStoreError(
      "strategy-none",
      `[${code}] strategy: "none" executes writes non-atomically ` +
        `(no transaction, no driver batch), so a failure midway leaves ` +
        `a partial write` +
        (runtime === "workers" || runtime === "node-multi"
          ? `, and under runtime: "${runtime}" concurrent isolates/instances ` +
            `make that unrecoverable. Refusing to start. `
          : `. Refusing to start under state: { memoryStores: "throw" }. `) +
        `Use strategy: "batch" or "transaction", or accept the risk ` +
        `explicitly with state: { memoryStores: "allow" }.`
    );
    // MemoryStoreError derives its code from the concern; strategy-none
    // has its own stable code.
    (error as { code: string }).code = code;
    throw error;
  }
  warnOnce(
    code,
    `[${code}] strategy: "none" executes writes non-atomically (no ` +
      `transaction, no driver batch): a failure midway leaves a ` +
      `partial write. Use strategy: "batch" or "transaction", or ` +
      `silence this with state: { memoryStores: "allow" }.`,
    options.warn
  );
}
