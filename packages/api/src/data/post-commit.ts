import type { DatabaseAdapter } from "../adapters/base.js";

export const AFTER_COMMIT = Symbol.for("honocube.afterCommit");

type AfterCommitTask = () => void | Promise<void>;

type TransactionWithCommitTasks = DatabaseAdapter<any, any, any> & {
  [AFTER_COMMIT]?: AfterCommitTask[];
};

/**
 * Queues a task on THIS request's transaction context only (H23).
 *
 * The execution runner wraps the (possibly shared singleton) adapter in
 * a per-request context object, so concurrent requests never share a
 * queue: one request's flush cannot run or clear another's callbacks,
 * and a failed request's callbacks are discarded with its context.
 */
export function registerAfterCommit(
  tx: DatabaseAdapter<any, any, any>,
  task: AfterCommitTask
): void {
  const adapter = tx as TransactionWithCommitTasks;
  // Own property, never inherited through the context prototype chain.
  if (!Object.prototype.hasOwnProperty.call(adapter, AFTER_COMMIT)) {
    adapter[AFTER_COMMIT] = [];
  }
  adapter[AFTER_COMMIT]!.push(task);
}

/**
 * Runs this context's queued tasks after its write committed.
 * The queue is cleared BEFORE invoking, so a task that registers more
 * work (or a re-entrant flush) cannot re-run the same callbacks.
 */
export async function flushAfterCommit(tx: DatabaseAdapter<any, any, any>): Promise<void> {
  const adapter = tx as TransactionWithCommitTasks;
  if (!Object.prototype.hasOwnProperty.call(adapter, AFTER_COMMIT)) return;
  const tasks = adapter[AFTER_COMMIT] ?? [];
  adapter[AFTER_COMMIT] = [];
  for (const task of tasks) await task();
}

/** Drops this context's queued tasks without running them (rollback). */
export function discardAfterCommit(tx: DatabaseAdapter<any, any, any>): void {
  const adapter = tx as TransactionWithCommitTasks;
  if (Object.prototype.hasOwnProperty.call(adapter, AFTER_COMMIT)) {
    adapter[AFTER_COMMIT] = [];
  }
}

/**
 * Wraps an adapter in a per-request context: method/property access
 * delegates to the underlying adapter, but the after-commit queue is
 * the context's own. This is what makes batch/`none` strategy safe on
 * a shared singleton adapter (D1/libSQL) under concurrency.
 */
export function createRequestContext<T extends DatabaseAdapter<any, any, any>>(adapter: T): T {
  const context = Object.create(adapter) as TransactionWithCommitTasks;
  context[AFTER_COMMIT] = [];
  return context as T;
}
