/**
 * Platform service ports (RFC 0002 §4.2).
 *
 * The kernel and optional packages depend on these interfaces only —
 * implementations live in consumer land or in thin adapter packages
 * (Better Auth for auth, Resend/SES for email, …).
 *
 * Cache, rate limiting and background jobs are vendor-port-only by
 * decision (table-ports Phase 1): no shipped SQL adapters/tables for
 * them. Cache/rate-limit state belongs in Redis/KV-class stores
 * (atomic increments and TTLs are the point); jobs belong in a real
 * queue (Cloudflare Queues, BullMQ, PgBoss) called directly from
 * hooks/outbox consumers — the former dead `QueuePort` (never
 * consumed by the kernel) was removed rather than kept as decoration.
 *
 * Request-scoped configs that reference Hono's `Context` (e.g.
 * `RateLimitConfig`, `NamingSeriesConfig`) stay in `@honocube/api` — this
 * package must remain dependency-free.
 */

// ---------------------------------------------------------------------------
// Cache / storage / rate limiting / idempotency / naming (existing ports)
// ---------------------------------------------------------------------------

export interface AppCache {
  get: (key: string) => any | Promise<any>;
  set: (key: string, value: any, ttl?: number) => void | Promise<void>;
  delete: (key: string) => void | Promise<void>;
  clear: (prefix: string) => void | Promise<void>;
}

export interface AppStorage {
  upload: (file: any, options: { folder?: string; name: string }) => Promise<string>;
  delete: (path: string) => Promise<void>;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  reset: number;
  retryAfter?: number;
}

export interface RateLimitStore {
  increment(
    key: string,
    cost: number,
    limit: number,
    windowMs: number
  ): Promise<RateLimitResult> | RateLimitResult;
  reset?(key: string): Promise<void> | void;
  clear?(): Promise<void> | void;
}

export interface RateLimiter {
  check: (key: string, limit: number, window: string) => boolean | Promise<boolean>;
  increment?: (
    key: string,
    cost: number,
    limit: number,
    windowMs: number
  ) => Promise<RateLimitResult> | RateLimitResult;
}

export interface IdempotencyResponse {
  status: number;
  headers?: Record<string, string>;
  body: any;
}

export interface IdempotencyRecord {
  status: "in_flight" | "completed";
  fingerprint: string;
  response?: IdempotencyResponse;
  createdAt: number;
  /** In-flight: lease expiry (reclaimable after). Completed: replay TTL expiry. */
  expiresAt: number;
  /** Token proving ownership of an in-flight claim (claim/complete/release). */
  claimToken?: string;
}

export interface IdempotencyClaimResult {
  /** True when the caller now owns the in-flight claim. */
  acquired: boolean;
  /** The pre-existing record when the claim was not acquired. */
  existing?: IdempotencyRecord | null;
}

/**
 * Idempotency storage port (P0.2 / H5). The claim must be ATOMIC
 * (set-if-absent / CAS): a get-then-set port lets two concurrent
 * requests both miss and both execute. Implementations:
 * - `claim` inserts the in-flight record only if no unexpired record
 *   exists; an expired in-flight lease or expired completed record may
 *   be reclaimed atomically.
 * - `complete`/`release` act only for the owning `claimToken`, so a
 *   stale owner whose lease was reclaimed cannot overwrite or delete
 *   the new owner's record. `complete` stores 2xx responses only.
 * Storages implementing only the legacy get/set/delete shape are
 * refused at startup unless the app explicitly allows legacy storage.
 */
export interface IdempotencyStorage {
  claim(key: string, record: IdempotencyRecord): Promise<IdempotencyClaimResult> | IdempotencyClaimResult;
  complete(key: string, claimToken: string, record: IdempotencyRecord): Promise<boolean> | boolean;
  release(key: string, claimToken: string): Promise<boolean> | boolean;
  get(key: string): Promise<IdempotencyRecord | null | undefined> | IdempotencyRecord | null | undefined;
  set(key: string, record: IdempotencyRecord, ttlMs: number): Promise<void> | void;
  delete?(key: string): Promise<void> | void;
  clear?(): Promise<void> | void;
}

/**
 * One naming-series allocation request. `seriesKey` is the stored
 * counter key: the resolved pattern prefix, plus the suffix when the
 * pattern has one — two patterns sharing a prefix but differing in
 * suffix are different series and must not share a counter (the old
 * prefix-only signature made them collide).
 */
export interface NamingCounterRequest {
  /** Resolved pattern text before the counter, e.g. "INV-2026-". */
  prefix: string;
  /** Resolved pattern text after the counter, e.g. "-BD". */
  suffix: string;
  /** Stored series key (prefix, plus suffix when present). Key counters by this. */
  seriesKey: string;
  /** Single write tenant, when tenancy is active. */
  tenantId?: string;
  /**
   * The kernel write's transaction adapter, when allocation must join
   * that transaction/batch. Reference adapters allocate through it;
   * custom counters may ignore it (allocation then commits separately
   * and a rolled-back write leaves a gap, never a duplicate).
   */
  tx?: any;
}

export interface NamingSeriesCounter {
  getNext: (request: NamingCounterRequest) => Promise<number> | number;
}

// ---------------------------------------------------------------------------
// Vendor ports (implementations are adapters — RFC 0002 P3)
// ---------------------------------------------------------------------------

/**
 * Auth — sessions, users, roles, 2FA, impersonation. Honocube only ever needs
 * "who is calling, with what roles, in which tenant"; Better Auth (or any
 * implementation) supplies it. Honocube ships no auth of its own.
 */
export interface AuthPort {
  /** Resolves the caller from the request context. */
  resolve: (c: any) => Promise<{
    id: string | number;
    roles?: string[];
    tenantId?: string | number | null;
    [key: string]: unknown;
  } | null> | {
    id: string | number;
    roles?: string[];
    tenantId?: string | number | null;
    [key: string]: unknown;
  } | null;
  /** Optional permission check used by `authorize` hooks. */
  can?: (
    actor: { id: string | number; roles?: string[] },
    action: string,
    resource: string
  ) => Promise<boolean> | boolean;
}

/**
 * Email delivery (Resend, SES, nodemailer, Postmark…). Template rendering is
 * separate and pure; this port only sends.
 */
export interface EmailPort {
  send: (message: {
    to: string | string[];
    subject: string;
    html?: string;
    text?: string;
    headers?: Record<string, string>;
  }) => Promise<void> | void;
}


/**
 * Realtime transport (Durable Objects, Pusher, Ably, SSE…). The in-memory
 * event bus is the kernel-local spine; this port is how events reach
 * external clients.
 */
export interface TransportPort {
  publish: (event: {
    channel?: string;
    type: string;
    resource: string;
    data?: any;
    tenantId?: string | number | null;
  }) => Promise<void> | void;
  subscribe?: (
    filter: { resources?: string[]; types?: string[]; tenantId?: string | number },
    handler: (event: any) => void
  ) => () => void;
}
