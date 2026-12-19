import { assumedCapabilities, type DatabaseAdapter, type DatabaseStrategy } from "../adapters/base.js";
import { ApiError } from "../utils/errors.js";
import { flushAfterCommit, discardAfterCommit, createRequestContext } from "./post-commit.js";

/**
 * Default execution strategy when the app does not ask for one. Batch is
 * preferred because D1/libSQL drivers support it; `resolveStrategy` falls
 * back to a transaction when the driver cannot batch.
 */
export const DEFAULT_STRATEGY: DatabaseStrategy = "batch";

/**
 * Resolves the adapter for a resource: the resource-level adapter when
 * supplied, otherwise the app-level adapter. An adapter may itself be a
 * request-scoped factory so bindings are resolved per request.
 */
export function createAdapterResolver(globalConfig: any, config: any) {
  // Factory adapters resolve once per request: handlers, tenancy,
  // idempotency scoping and the transaction runner all share the one
  // instance the factory produced for this `c`. A throwing factory is
  // not cached.
  const perRequest = new WeakMap<object, DatabaseAdapter<any, any, any>>();
  return (c: any): DatabaseAdapter<any, any, any> => {
    const cacheable = c !== null && (typeof c === "object" || typeof c === "function");
    if (cacheable) {
      const memo = perRequest.get(c);
      if (memo) return memo;
    }
    const adapter = config.adapter ?? globalConfig?.adapter;
    if (!adapter) {
      throw ApiError.internal(`Adapter not found for resource: ${config.name}. Ensure it is provided in defineResource or createApp.`);
    }
    const resolved = typeof adapter === "function" ? adapter(c) : adapter;
    if (cacheable) perRequest.set(c, resolved);
    return resolved;
  };
}

/**
 * Resolves the execution strategy for a request.
 *
 * The `batch` strategy requires the driver to expose `db.batch()`. When the
 * driver cannot batch, we fall back to `transaction`, which is atomic on
 * every driver that supports transactions — rather than silently degrading
 * to non-atomic sequential writes.
 */
export function createStrategyResolver(globalConfig: any) {
  return (
    adapter: DatabaseAdapter<any, any, any>,
    requested?: DatabaseStrategy
  ): DatabaseStrategy => {
    const strategy = requested ?? globalConfig?.strategy ?? DEFAULT_STRATEGY;
    if (strategy !== "batch") return strategy;

    if (adapter.supportsBatch && !adapter.supportsBatch()) {
      return "transaction";
    }
    return "batch";
  };
}

/**
 * Runs a write callback through the resolved strategy. Batch leaves
 * atomicity to the driver's batch (so no transaction wrapper is added);
 * imperative and forced paths run inside a transaction. Nested writes
 * force a transaction because the generated parent id is only known
 * after the parent insert.
 *
 * Every call gets a PER-REQUEST context wrapping the adapter (H23):
 * after-commit callbacks registered during this call belong to this
 * call alone, flush only after this call's write commits, and are
 * discarded if it fails — even when the underlying adapter is a shared
 * singleton (batch/`none` strategy on D1/libSQL).
 */
export function createTransactionRunner(
  getAdapter: (c: any) => DatabaseAdapter<any, any, any>,
  resolveStrategy: (adapter: any) => DatabaseStrategy
) {
  return async <T>(
    c: any,
    cb: (tx: DatabaseAdapter<any, any, any>) => Promise<T>,
    forceTransaction = false
  ): Promise<T> => {
    const adapter = getAdapter(c) as DatabaseAdapter<any, any, any>;
    const strategy = resolveStrategy(adapter);

    if (strategy === "transaction" || forceTransaction) {
      // Fail fast (P0.6): a batch-only driver (D1, neon-http,
      // sqlite-proxy) has no interactive transaction to force. The
      // write pipeline refuses the known cases earlier with a more
      // specific code (D1_NESTED_TRANSACTION_UNSUPPORTED,
      // ATOMIC_BATCH_GUARD_REQUIRED); this guard stops any other path
      // from issuing a BEGIN the driver cannot honour and then
      // running statements non-atomically under a transaction's name.
      const caps = assumedCapabilities(adapter);
      if (!caps.interactiveTransaction) {
        throw new ApiError(500, "INTERACTIVE_TRANSACTION_UNSUPPORTED",
          `Driver "${caps.driver}" has no interactive transactions, so this ` +
          `write cannot run in a transaction. Use the batch strategy ` +
          `(supplying client-generated ids for nested creates), split the ` +
          `write into separate calls, or use a driver with interactive ` +
          `transactions such as libSQL. Nothing was written.`);
      }
      let context: DatabaseAdapter<any, any, any> | undefined;
      let result: T;
      try {
        result = await adapter.transaction(async (tx) => {
          context = createRequestContext(tx);
          return cb(context);
        });
      } catch (error) {
        if (context) discardAfterCommit(context);
        throw error;
      }
      // Drizzle must resolve its outer transaction callback before hooks
      // run. A successful real commit has already returned at this point.
      if (context) await flushAfterCommit(context);
      return result;
    }

    // Batch / none: no transaction wrapper — the driver's batch is the
    // atomic unit — but still a per-request context for after-commit.
    const context = createRequestContext(adapter);
    let result: T;
    try {
      result = await cb(context);
    } catch (error) {
      discardAfterCommit(context);
      throw error;
    }
    await flushAfterCommit(context);
    return result;
  };
}
