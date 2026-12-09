import type { DatabaseAdapter, DatabaseStrategy } from "../adapters/base.js";
import { ApiError } from "../utils/errors.js";
import { flushAfterCommit } from "./post-commit.js";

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
  return (c: any): DatabaseAdapter<any, any, any> => {
    const adapter = config.adapter ?? globalConfig?.adapter;
    if (!adapter) {
      throw ApiError.internal(`Adapter not found for resource: ${config.name}. Ensure it is provided in defineResource or createApp.`);
    }
    return typeof adapter === "function" ? adapter(c) : adapter;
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
 * Runs a write callback through the resolved strategy. Batch leaves atomicity
 * to the driver's batch (so no transaction wrapper is added); imperative and
 * forced paths run inside a transaction. Nested writes force a transaction
 * because the generated parent id is only known after the parent insert.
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
      let transaction = adapter as DatabaseAdapter<any, any, any>;
      const result = await adapter.transaction(async (tx) => {
        transaction = tx;
        return cb(tx);
      });
      // Drizzle must resolve its outer transaction callback before hooks run.
      // A successful real commit has already returned at this point.
      await flushAfterCommit(transaction);
      return result;
    } else if (strategy === "none" || strategy === "batch") {
      // For batch, we don't wrap in a transaction here because the inner logic
      // will call tx.batch() which handles atomicity.
      const result = await cb(adapter);
      await flushAfterCommit(adapter);
      return result;
    } else {
      return await adapter.transaction(cb);
    }
  };
}
