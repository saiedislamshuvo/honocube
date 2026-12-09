import type { DatabaseAdapter } from "../adapters/base.js";

export const AFTER_COMMIT = Symbol.for("honocube.afterCommit");

type TransactionWithCommitTasks = DatabaseAdapter<any, any, any> & {
  [AFTER_COMMIT]?: Array<() => void | Promise<void>>;
};

/** Queues task on this transaction only; never on a shared request-isolate global. */
export function registerAfterCommit(
  tx: DatabaseAdapter<any, any, any>,
  task: () => void | Promise<void>
): void {
  const adapter = tx as TransactionWithCommitTasks;
  adapter[AFTER_COMMIT] ??= [];
  adapter[AFTER_COMMIT].push(task);
}

/** Runs only after the caller's write callback succeeded (commit phase). */
export async function flushAfterCommit(tx: DatabaseAdapter<any, any, any>): Promise<void> {
  const adapter = tx as TransactionWithCommitTasks;
  for (const callback of adapter[AFTER_COMMIT] ?? []) await callback();
  adapter[AFTER_COMMIT] = [];
}
