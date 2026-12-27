/**
 * Dead-letter visibility — the simple in-process half.
 *
 * The runner already calls `onDeadLetter` for every job it gives up
 * on; this store collects those results so an operator surface (an
 * admin route you mount, a health endpoint, a test) can list them.
 * It is deliberately memory-only and capped: durable dead-letter
 * storage belongs to your transport (Cloudflare Queues DLQ, your
 * Redis/Kafka adapter) or your own `onDeadLetter` that writes to a
 * table you own. No jobs table is imposed.
 *
 * ```ts
 * const deadLetters = createMemoryDeadLetterStore();
 * const jobs = createJobs({ adapter, jobs: [...], onDeadLetter: deadLetters.onDeadLetter });
 * // later: deadLetters.list({ tenantId })
 * ```
 */

import type { JobDispatchResult } from "@honocube/contracts";

export interface DeadLetterEntry extends JobDispatchResult {
  /** ISO time the job dead-lettered (collector clock). */
  deadLetteredAt: string;
}

export interface MemoryDeadLetterStore {
  /** Pass as `onDeadLetter` to createJobs/createJobRunner. */
  onDeadLetter: (result: JobDispatchResult) => void;
  /** Newest first; optionally filtered by tenant/job name. */
  list(filter?: { tenantId?: string; name?: string; limit?: number }): DeadLetterEntry[];
  clear(filter?: { tenantId?: string; name?: string }): number;
  readonly size: number;
}

export function createMemoryDeadLetterStore(options: {
  /** Cap on retained entries (oldest dropped). Default 500. */
  maxEntries?: number;
  now?: () => number;
} = {}): MemoryDeadLetterStore {
  const maxEntries = options.maxEntries ?? 500;
  const entries: DeadLetterEntry[] = [];
  const matches = (
    entry: DeadLetterEntry,
    filter?: { tenantId?: string; name?: string }
  ) =>
    (!filter?.tenantId || entry.tenantId === filter.tenantId) &&
    (!filter?.name || entry.name === filter.name);

  return {
    onDeadLetter(result) {
      entries.unshift({
        ...result,
        deadLetteredAt: new Date(options.now?.() ?? Date.now()).toISOString(),
      });
      if (entries.length > maxEntries) entries.length = maxEntries;
    },
    list(filter) {
      const scoped = entries.filter((e) => matches(e, filter));
      return filter?.limit && filter.limit > 0
        ? scoped.slice(0, filter.limit)
        : scoped;
    },
    clear(filter) {
      let removed = 0;
      for (let i = entries.length - 1; i >= 0; i--) {
        if (matches(entries[i]!, filter)) {
          entries.splice(i, 1);
          removed++;
        }
      }
      return removed;
    },
    get size() {
      return entries.length;
    },
  };
}
