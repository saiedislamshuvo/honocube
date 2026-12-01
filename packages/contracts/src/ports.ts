/**
 * Platform service ports (RFC 0002 §4.2).
 *
 * The kernel and optional packages depend on these interfaces only —
 * implementations live in consumer land or in thin adapter packages
 * (Better Auth for auth, Resend/SES for email, BullMQ/CF Queues for jobs, …).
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
  expiresAt: number;
}

export interface IdempotencyStorage {
  get(key: string): Promise<IdempotencyRecord | null | undefined> | IdempotencyRecord | null | undefined;
  set(key: string, record: IdempotencyRecord, ttlMs: number): Promise<void> | void;
  delete?(key: string): Promise<void> | void;
  clear?(): Promise<void> | void;
}

export interface NamingSeriesCounter {
  getNext: (prefix: string, tenantId?: string, tx?: any) => Promise<number> | number;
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
 * Background job queue (Cloudflare Queues, BullMQ, PgBoss…).
 */
export interface QueuePort {
  enqueue: (job: {
    name: string;
    payload?: any;
    runAt?: Date | number;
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
