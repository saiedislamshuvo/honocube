/**
 * Transactional outbox contracts — the kernel seam records events through a
 * consumer-supplied sink; storage and dispatch live in `@honocube/webhooks`.
 */
import type { PluginTenantScope } from "./plugin-tenant.js";

export type OutboxEvent =
  | "create"
  | "update"
  | "delete"
  | "batch-update"
  | "batch-delete"
  | "transition"
  | "restore"
  | string;

export type OutboxStatus = "pending" | "processing" | "delivered" | "failed";

export interface OutboxRecord<TPayload = any> {
  id: string;
  resource: string;
  recordId: string | number;
  event: OutboxEvent;
  payload: TPayload;
  headers?: Record<string, string>;
  tenantId?: string | number | null;
  status: OutboxStatus;
  attempts: number;
  lastError?: string | null;
  nextRetryAt?: string | null;
  createdAt: string;
  updatedAt?: string | null;
}

/**
 * Strips non-JSON-safe values (Drizzle columns/SQL fragments, functions,
 * cycles) from an outbox payload so records can be signed, stored and
 * replayed. Returns a plain JSON-compatible value.
 */
export function toJsonSafe(value: unknown): unknown {
  if (value === undefined || value === null) return value;
  const text = JSON.stringify(value, (_k, v) => {
    if (typeof v === "bigint") {
      // Exact string form: dropping it lost bigint columns (e.g. a
      // bigint version) from payloads; Number() would round them.
      return v.toString();
    }
    if (typeof v === "function" || typeof v === "symbol") {
      return undefined;
    }
    if (typeof v === "object" && v !== null) {
      const name = v.constructor?.name ?? "";
      if (
        typeof (v as any).toQuery === "function" ||
        name.includes("SQL") ||
        name.includes("Table") ||
        name.includes("Column")
      ) {
        return undefined;
      }
    }
    return v;
  });
  // The replacer can drop the top-level value entirely (e.g. a Column) —
  // stringify then returns undefined rather than a JSON text.
  return text === undefined ? undefined : JSON.parse(text);
}


/** Status transition patch applied by dispatch/retry loops. */
export interface OutboxStatusPatch {
  status: OutboxStatus;
  attempts?: number;
  lastError?: string | null;
  nextRetryAt?: string | null;
}

/**
 * Transactional outbox store port (table-ports Phase 1) — the one
 * definition site for the seam the kernel records through and
 * `@honocube/webhooks` persists/dispatches from. The kernel ships no
 * outbox table; storage is the consumer's (reference Drizzle adapter
 * in webhooks, or any implementation of this port).
 *
 * Tenant scope is explicit where the operation is tenant-facing
 * (`clear`); dispatch-path operations (`listDue`, `updateStatus`) are
 * trusted operator code and take no scope — there is no implicit
 * all-tenants mode for tenant-facing reads.
 */
export interface OutboxStore {
  /** Persists one record (tenant already stamped by the kernel). */
  record(entry: OutboxRecord): OutboxRecord | Promise<OutboxRecord>;
  /**
   * Rebinds the store to the mutation's active database transaction
   * when the backing adapter is Drizzle, so the outbox row commits or
   * rolls back with the write it describes.
   */
  inTransaction?(tx: any): OutboxStore;
  /**
   * Builds (does not execute) the insert statement for an entry, bound
   * to the mutation's db, so the kernel can enlist it in the same
   * atomic driver batch. Stores without this (memory) are deferred to
   * after-commit.
   */
  enlistStatement?(entry: OutboxRecord, tx: any): any;
  /** Pending entries whose nextRetryAt is due (or never set). Dispatch path. */
  listDue?(limit?: number): OutboxRecord[] | Promise<OutboxRecord[]>;
  /** Applies a dispatch status transition by id. Dispatch path. */
  updateStatus?(id: string, patch: OutboxStatusPatch): void | Promise<void>;
  /** Reads one record by id (dispatch path, trusted operator code). */
  get?(id: string): OutboxRecord | undefined | Promise<OutboxRecord | undefined>;
  /**
   * Atomically claims one delivery attempt: succeeds only while the
   * record is `pending`/`processing` with `attempts < attempt`, and
   * moves it to `processing` with `attempts = attempt`. This is the
   * idempotency gate for queue redelivery — a duplicate delivery of
   * the same attempt, or one arriving after a terminal transition,
   * claims nothing and must not deliver again.
   */
  claim?(id: string, attempt: number): boolean | Promise<boolean>;
  /**
   * Atomically claims a record for enqueueing: succeeds only while
   * the record is still `pending`, moving it to `processing`
   * (attempts unchanged, retry schedule cleared). This is the
   * pre-enqueue gate in jobs mode — if the outbox poll already
   * delivered, failed, or claimed the record between commit and
   * enqueue, the claim loses and the caller must skip enqueueing
   * rather than resurrecting a terminal record or rewinding its
   * attempt counter from a stale snapshot.
   */
  claimPending?(id: string): boolean | Promise<boolean>;
  /**
   * Atomically resets the attempt claim of a stuck record:
   * succeeds only while the record is still `processing` with
   * exactly `expectedAttempts`, resetting attempts to 0 (retry
   * schedule cleared) so a re-enqueued job's first attempt can
   * claim it. If a queue retry claimed a newer attempt, the record
   * reached a terminal state, or another recovery already reset
   * it since the caller read it, the reset loses and the caller
   * must skip re-enqueueing.
   */
  resetClaim?(id: string, expectedAttempts: number): boolean | Promise<boolean>;
  /** Records in one status, oldest first (stuck-delivery recovery). */
  listByStatus?(
    status: OutboxStatus,
    limit?: number
  ): OutboxRecord[] | Promise<OutboxRecord[]>;
  /** Clears only the caller's tenant scope. */
  clear?(scope: PluginTenantScope): void | Promise<void>;
}

/**
 * Batch enlistment context handed to an outbox sink running inside a
 * driver batch (no real transaction): enlist a statement in the same
 * atomic batch, or defer work until after the write commits.
 */
export interface OutboxEnlistment {
  /** True when the write runs as a driver batch (no real tx). */
  batch: boolean;
  /** Enlist a statement in the same atomic batch. */
  enlist: (stmt: any) => void;
  /** Run after this request's write commits (discarded on failure). */
  defer: (task: () => void | Promise<void>) => void;
}
