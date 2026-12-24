/**
 * Background job contracts — the one definition site for job definitions,
 * the wire envelope, enqueue options, the handler registry and the
 * pluggable queue transport (`QueueAdapter`) that `@honocube/jobs`
 * implements (Cloudflare Queues + in-memory reference adapters) and that
 * developers implement themselves for Redis/Kafka/BullMQ/… .
 *
 * Decisions baked in here (Issue 1):
 *
 * - Public names are `jobs` / `defineJob` / `enqueue` / `QueueAdapter`.
 *   No "port" in public names.
 * - Jobs are registered in code, once, and the same registry serves every
 *   tenant. There is no per-tenant job definition and no admin UI bound
 *   to jobs; a job package is an ordinary package installed with any
 *   package manager.
 * - The kernel owns no job tables and imposes no schema. Transport and
 *   storage belong to the queue the operator already runs.
 * - Delivery is **at-least-once** on every transport. A handler can run
 *   more than once for one enqueue (redelivery after a crash, a retry
 *   whose ack was lost, …), so handlers must be idempotent. Passing an
 *   `idempotencyKey` lets adapters/runners dedupe where they can (the
 *   in-memory adapter dedupes at enqueue; a runner with an
 *   {@link JobIdempotencyStore} dedupes at dispatch), but no transport
 *   turns at-least-once into exactly-once.
 * - Tenant context propagates in the envelope and fails closed: a job
 *   that requires a tenant (the default) cannot be enqueued without one
 *   and is never dispatched without one. There is no implicit
 *   all-tenants/global fallback; system jobs opt out explicitly with
 *   `tenant: "none"`, and single-tenant deployments opt in explicitly
 *   with `tenancy: { mode: "single" }` (see plugin-tenant).
 *
 * Zero dependencies, like the rest of contracts.
 */

import { SINGLE_TENANT_ID, type PluginTenancyOptions } from "./plugin-tenant.js";

// ---------------------------------------------------------------------------
// Tenant + caller context propagation
// ---------------------------------------------------------------------------

/**
 * Caller context captured at enqueue time and handed to the handler
 * unchanged. This is how tenant/actor/request identity crosses the queue
 * boundary — the handler never re-derives it from ambient state, and it
 * can never widen it: the envelope's tenant is fixed at enqueue.
 */
export interface JobContext {
  /** Tenant the job belongs to. Must agree with `EnqueueOptions.tenantId`. */
  tenantId?: string | number | null;
  /** Actor/user who caused the enqueue, for audit inside the handler. */
  actorId?: string | number | null;
  /** Correlation id of the originating request/operation. */
  requestId?: string;
  /** Free-form JSON-safe metadata (kept small; it travels in the envelope). */
  metadata?: Record<string, unknown>;
}

/**
 * How a job relates to tenancy:
 *
 * - `"required"` (default) — fail closed: enqueue without a resolved
 *   tenant throws, dispatch of an unstamped envelope dead-letters
 *   without running the handler.
 * - `"optional"` — tenant is propagated when present; unstamped jobs
 *   run with `tenantId: undefined`. For jobs that are safe either way.
 * - `"none"` — system/platform job (cleanup, rollups). Enqueueing one
 *   with a tenant is an error, so a tenant stamp can never leak into a
 *   job that assumes global scope.
 */
export type JobTenantMode = "required" | "optional" | "none";

// ---------------------------------------------------------------------------
// Retry / backoff policy
// ---------------------------------------------------------------------------

/**
 * Retry policy for a job. `maxAttempts` counts total deliveries
 * (1 = never retry). Delay before retrying attempt `n` (1-based, the
 * attempt that just failed) is
 * `min(maxDelayMs, initialDelayMs * backoffMultiplier^(n-1))`, with
 * optional full jitter. A transport may cap the delay it honours
 * (Cloudflare Queues caps `delaySeconds` at 24h); the runner clamps to
 * what the adapter reports it can do only by passing the computed
 * delay through — adapters must not silently drop a retry.
 */
export interface JobRetryPolicy {
  /** Total deliveries before dead-lettering. Default 3. */
  maxAttempts?: number;
  /** Delay before the first retry, ms. Default 1000. */
  initialDelayMs?: number;
  /** Cap for the computed backoff delay, ms. Default 60_000. */
  maxDelayMs?: number;
  /** Exponential factor per attempt. Default 2. */
  backoffMultiplier?: number;
  /** `"full"` (default) randomises the delay in `[0, computed]`. */
  jitter?: "full" | "none";
}

/** A retry policy with every field resolved. Stored in the envelope. */
export type ResolvedJobRetryPolicy = Required<JobRetryPolicy>;

export const DEFAULT_JOB_RETRY_POLICY: ResolvedJobRetryPolicy = Object.freeze({
  maxAttempts: 3,
  initialDelayMs: 1000,
  maxDelayMs: 60_000,
  backoffMultiplier: 2,
  jitter: "full",
});

/**
 * Resolves a (possibly partial, possibly layered) retry policy.
 * Later layers win field-by-field: definition policy, then per-enqueue
 * override. Invalid values throw — a silently ignored retry knob is a
 * job that retries forever or not at all.
 */
export function resolveJobRetryPolicy(
  ...layers: readonly (JobRetryPolicy | undefined)[]
): ResolvedJobRetryPolicy {
  const resolved: ResolvedJobRetryPolicy = { ...DEFAULT_JOB_RETRY_POLICY };
  for (const layer of layers) {
    if (!layer) continue;
    if (layer.maxAttempts !== undefined) resolved.maxAttempts = layer.maxAttempts;
    if (layer.initialDelayMs !== undefined) resolved.initialDelayMs = layer.initialDelayMs;
    if (layer.maxDelayMs !== undefined) resolved.maxDelayMs = layer.maxDelayMs;
    if (layer.backoffMultiplier !== undefined) {
      resolved.backoffMultiplier = layer.backoffMultiplier;
    }
    if (layer.jitter !== undefined) resolved.jitter = layer.jitter;
  }
  if (!Number.isInteger(resolved.maxAttempts) || resolved.maxAttempts < 1) {
    throw new JobDefinitionError(
      `retry.maxAttempts must be an integer >= 1, got ${resolved.maxAttempts}.`
    );
  }
  for (const field of ["initialDelayMs", "maxDelayMs"] as const) {
    if (!Number.isFinite(resolved[field]) || resolved[field] < 0) {
      throw new JobDefinitionError(
        `retry.${field} must be a finite number >= 0, got ${resolved[field]}.`
      );
    }
  }
  if (!Number.isFinite(resolved.backoffMultiplier) || resolved.backoffMultiplier < 1) {
    throw new JobDefinitionError(
      `retry.backoffMultiplier must be a finite number >= 1, got ${resolved.backoffMultiplier}.`
    );
  }
  if (resolved.jitter !== "full" && resolved.jitter !== "none") {
    throw new JobDefinitionError(
      `retry.jitter must be "full" or "none", got ${JSON.stringify(resolved.jitter)}.`
    );
  }
  return resolved;
}

/**
 * Backoff delay (ms) before redelivering after `failedAttempt`
 * (1-based) threw. `random` is injectable for tests; it is only
 * consulted when the policy asks for jitter.
 */
export function jobRetryDelayMs(
  policy: ResolvedJobRetryPolicy,
  failedAttempt: number,
  random: () => number = Math.random
): number {
  const exponent = Math.max(0, failedAttempt - 1);
  const computed = Math.min(
    policy.maxDelayMs,
    policy.initialDelayMs * policy.backoffMultiplier ** exponent
  );
  if (policy.jitter === "none") return Math.round(computed);
  return Math.round(computed * Math.min(1, Math.max(0, random())));
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Invalid job definition / enqueue options. Thrown at the call site. */
export class JobDefinitionError extends Error {
  readonly code = "JOB_DEFINITION_INVALID";
  constructor(message: string) {
    super(message);
    this.name = "JobDefinitionError";
  }
}

/** Enqueue/dispatch refused because tenant context is missing or conflicting. */
export class JobTenantError extends Error {
  readonly code = "JOB_TENANT_REQUIRED";
  constructor(message: string) {
    super(message);
    this.name = "JobTenantError";
  }
}

/**
 * Throw from a handler to control retry semantics explicitly.
 * `retryable: false` dead-letters immediately (bad payload, gone
 * record — retrying cannot help). Any other thrown value is treated as
 * retryable until `maxAttempts` is exhausted.
 */
export class JobError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  constructor(
    message: string,
    options?: { code?: string; retryable?: boolean; cause?: unknown }
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "JobError";
    this.code = options?.code ?? "JOB_FAILED";
    this.retryable = options?.retryable ?? true;
  }
}

export function isJobError(error: unknown): error is JobError {
  return (
    error instanceof JobError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { name?: unknown }).name === "JobError" &&
      typeof (error as { retryable?: unknown }).retryable === "boolean")
  );
}

/** Convenience: a handler failure that must not be retried. */
export function nonRetryableJobError(message: string, code?: string): JobError {
  return new JobError(message, { retryable: false, code });
}

// ---------------------------------------------------------------------------
// Job definition + handler
// ---------------------------------------------------------------------------

/** Context handed to a handler for one delivery. */
export interface JobHandlerContext {
  /** Envelope id (stable across retries of one enqueue). */
  jobId: string;
  /** Job name as registered. */
  name: string;
  /** Delivery attempt, 1-based. `attempt === maxAttempts` is the last try. */
  attempt: number;
  maxAttempts: number;
  /**
   * Tenant stamped at enqueue, propagated unchanged. Present for every
   * `tenant: "required"` job (dispatch refuses unstamped envelopes);
   * `undefined` only for `"optional"`/`"none"` jobs enqueued unstamped.
   */
  tenantId?: string;
  /** Caller context captured at enqueue (actor, request id, metadata). */
  context: JobContext;
  idempotencyKey?: string;
  /** ISO timestamp of the original enqueue. */
  enqueuedAt: string;
  /** ISO timestamp the job was scheduled for, when delayed/scheduled. */
  runAt?: string;
}

/**
 * A job handler. Resolve to ack the delivery; throw to retry (or
 * dead-letter once attempts are exhausted / the error is
 * non-retryable). Must be idempotent: delivery is at-least-once.
 */
export type JobHandler<TPayload = unknown> = (
  payload: TPayload,
  ctx: JobHandlerContext
) => void | Promise<void>;

/**
 * One job, defined in code and registered once for all tenants.
 * `handler` may be omitted on a producer-only definition (enqueue side
 * shares the definition; the consumer process registers the handler) —
 * dispatching to a handler-less definition dead-letters as unknown.
 */
export interface JobDefinition<TPayload = unknown, TName extends string = string> {
  /** Unique job name, e.g. `"send-welcome-email"`. */
  name: TName;
  description?: string;
  handler?: JobHandler<TPayload>;
  /** Default retry policy; per-enqueue options may override fields. */
  retry?: JobRetryPolicy;
  /** Tenancy rule. Default `"required"` (fail closed). */
  tenant?: JobTenantMode;
}

const JOB_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export function assertValidJobName(name: unknown): asserts name is string {
  if (typeof name !== "string" || !JOB_NAME_PATTERN.test(name)) {
    throw new JobDefinitionError(
      `Job name must match ${JOB_NAME_PATTERN} (letters, digits, ".", "_", ":", "-"), got ${JSON.stringify(name)}.`
    );
  }
}

function validateDefinition(definition: JobDefinition<any, any>): void {
  assertValidJobName(definition?.name);
  if (definition.handler !== undefined && typeof definition.handler !== "function") {
    throw new JobDefinitionError(`Job "${definition.name}": handler must be a function.`);
  }
  if (
    definition.tenant !== undefined &&
    definition.tenant !== "required" &&
    definition.tenant !== "optional" &&
    definition.tenant !== "none"
  ) {
    throw new JobDefinitionError(
      `Job "${definition.name}": tenant must be "required", "optional" or "none".`
    );
  }
  // Resolve now so a bad policy fails at definition, not first enqueue.
  resolveJobRetryPolicy(definition.retry);
}

/**
 * Defines a job with full payload typing at the definition site.
 *
 * ```ts
 * const sendWelcome = defineJob<{ userId: string }>(
 *   "send-welcome-email",
 *   async (payload, ctx) => { … ctx.tenantId … },
 *   { retry: { maxAttempts: 5 } }
 * );
 * ```
 *
 * The object form `defineJob({ name, handler, … })` is equivalent and
 * is the producer-only form when `handler` is omitted.
 */
export function defineJob<TPayload = unknown, TName extends string = string>(
  name: TName,
  handler: JobHandler<TPayload>,
  options?: Omit<JobDefinition<TPayload, TName>, "name" | "handler">
): JobDefinition<TPayload, TName>;
export function defineJob<TPayload = unknown, TName extends string = string>(
  definition: JobDefinition<TPayload, TName>
): JobDefinition<TPayload, TName>;
export function defineJob(
  nameOrDefinition: string | JobDefinition<any, any>,
  handler?: JobHandler<any>,
  options?: Omit<JobDefinition<any, any>, "name" | "handler">
): JobDefinition<any, any> {
  const definition: JobDefinition<any, any> =
    typeof nameOrDefinition === "string"
      ? { ...options, name: nameOrDefinition, handler }
      : { ...nameOrDefinition };
  validateDefinition(definition);
  return Object.freeze(definition);
}

// ---------------------------------------------------------------------------
// Registry (code registration, same for all tenants)
// ---------------------------------------------------------------------------

/**
 * The set of jobs a process knows. Registered in code at startup;
 * duplicate names fail fast (two handlers for one name is a wiring bug,
 * never a last-one-wins). One registry serves every tenant — tenancy
 * travels in the envelope, not in registration.
 */
export interface JobRegistry {
  register<TPayload>(job: JobDefinition<TPayload, any>): JobRegistry;
  get(name: string): JobDefinition<any, any> | undefined;
  has(name: string): boolean;
  /** Registered definitions, in registration order. */
  list(): readonly JobDefinition<any, any>[];
  names(): readonly string[];
}

export function createJobRegistry(
  jobs: readonly JobDefinition<any, any>[] = []
): JobRegistry {
  const byName = new Map<string, JobDefinition<any, any>>();
  const registry: JobRegistry = {
    register(job) {
      validateDefinition(job);
      if (byName.has(job.name)) {
        throw new JobDefinitionError(
          `Job "${job.name}" is already registered; job names must be unique in a registry.`
        );
      }
      byName.set(job.name, job);
      return registry;
    },
    get: (name) => byName.get(name),
    has: (name) => byName.has(name),
    list: () => [...byName.values()],
    names: () => [...byName.keys()],
  };
  for (const job of jobs) registry.register(job);
  return registry;
}

// ---------------------------------------------------------------------------
// Envelope (wire shape)
// ---------------------------------------------------------------------------

/**
 * The message every transport carries. JSON-safe by construction
 * (payload/context are validated at enqueue), versioned (`v: 1`), and
 * self-describing enough to dead-letter intelligently: name, tenant,
 * attempt budget and retry policy all travel with the job, so a
 * consumer never needs the producer's configuration to honour them.
 */
export interface JobEnvelope<TPayload = unknown> {
  v: 1;
  /** Stable across retries of one enqueue. */
  id: string;
  name: string;
  payload: TPayload;
  /** Tenant stamp. Absent only for `"optional"`/`"none"` jobs. */
  tenantId?: string;
  context: JobContext;
  idempotencyKey?: string;
  /**
   * Delivery attempt this envelope represents, 1-based. Transports
   * that redeliver the identical body (Cloudflare Queues) report their
   * own attempt count on the delivery; the runner takes the max.
   */
  attempt: number;
  maxAttempts: number;
  retry: ResolvedJobRetryPolicy;
  enqueuedAt: string;
  runAt?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Throws unless `value` survives a JSON round-trip unchanged in shape. */
export function assertJsonSafeJobValue(value: unknown, label: string): void {
  const seen = new Set<object>();
  const visit = (current: unknown, path: string): void => {
    if (current === null || typeof current === "string" || typeof current === "boolean") {
      return;
    }
    if (typeof current === "number") {
      if (!Number.isFinite(current)) {
        throw new JobDefinitionError(`${label} at ${path} must be a finite number.`);
      }
      return;
    }
    if (Array.isArray(current)) {
      if (seen.has(current)) {
        throw new JobDefinitionError(`${label} at ${path} is circular; job payloads must be JSON-safe.`);
      }
      seen.add(current);
      current.forEach((item, index) => visit(item, `${path}[${index}]`));
      seen.delete(current);
      return;
    }
    if (isPlainObject(current)) {
      if (seen.has(current)) {
        throw new JobDefinitionError(`${label} at ${path} is circular; job payloads must be JSON-safe.`);
      }
      seen.add(current);
      for (const [key, item] of Object.entries(current)) {
        if (item === undefined) continue; // dropped by JSON, harmless
        visit(item, `${path}.${key}`);
      }
      seen.delete(current);
      return;
    }
    throw new JobDefinitionError(
      `${label} at ${path} must be JSON-safe (plain objects, arrays, strings, finite numbers, booleans, null); ` +
        `got ${typeof current === "object" ? (current as object).constructor?.name ?? "object" : typeof current}. ` +
        `Pass ids and re-load records in the handler instead of enqueueing live objects.`
    );
  };
  visit(value, label);
}

function normalizeTenantId(value: string | number | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  const text = String(value).trim();
  return text === "" ? undefined : text;
}

/**
 * Resolves the tenant stamp for one enqueue, failing closed:
 *
 * - conflicting `tenantId` vs `context.tenantId` throws (never pick one
 *   silently — that is how a job lands in the wrong tenant);
 * - the reserved single-tenant bucket cannot be presented as a real
 *   tenant in multi mode;
 * - `"required"` with no tenant throws unless single-tenant mode stamps
 *   the bucket; `"none"` with a tenant throws.
 */
export function resolveJobTenantId(
  job: Pick<JobDefinition<any, any>, "name" | "tenant">,
  options: Pick<EnqueueOptions, "tenantId" | "context">,
  tenancy?: PluginTenancyOptions
): string | undefined {
  const mode = job.tenant ?? "required";
  const fromOption = normalizeTenantId(options.tenantId);
  const fromContext = normalizeTenantId(options.context?.tenantId);
  if (fromOption !== undefined && fromContext !== undefined && fromOption !== fromContext) {
    throw new JobTenantError(
      `Job "${job.name}": tenantId "${fromOption}" conflicts with context.tenantId "${fromContext}"; refusing to guess the tenant.`
    );
  }
  let tenantId = fromOption ?? fromContext;
  if (tenantId === SINGLE_TENANT_ID && tenancy?.mode !== "single") {
    throw new JobTenantError(
      `Job "${job.name}": "${SINGLE_TENANT_ID}" is the reserved single-tenant bucket, not a real tenant. ` +
        `Opt in with tenancy: { mode: "single" } for single-tenant deployments.`
    );
  }
  if (mode === "none") {
    if (tenantId !== undefined) {
      throw new JobTenantError(
        `Job "${job.name}" is tenant: "none" (system job) but was enqueued with tenant "${tenantId}". ` +
          `Remove the tenant, or change the job's tenant mode.`
      );
    }
    return undefined;
  }
  if (tenantId === undefined && tenancy?.mode === "single") {
    tenantId = tenancy.singleTenantId?.trim() || SINGLE_TENANT_ID;
  }
  if (tenantId === undefined && mode === "required") {
    throw new JobTenantError(
      `Job "${job.name}" requires a tenant: pass tenantId (or context.tenantId) resolved from the ` +
        `caller's request context. Jobs never fall back to all tenants; declare tenant: "none" ` +
        `for system jobs or tenancy: { mode: "single" } for single-tenant deployments.`
    );
  }
  return tenantId;
}

// ---------------------------------------------------------------------------
// Enqueue options + result
// ---------------------------------------------------------------------------

export interface EnqueueOptions {
  /**
   * Tenant the job belongs to, resolved from caller context (never from
   * a request body/query). Alternatively set `context.tenantId`; the two
   * must agree when both are given.
   */
  tenantId?: string | number | null;
  /** Caller context propagated to the handler (actor, request id, …). */
  context?: JobContext;
  /** Delay before first delivery, ms. Mutually exclusive with `runAt`. */
  delayMs?: number;
  /**
   * Schedule first delivery at an absolute time (Date, ISO string or
   * epoch ms). A past time means "as soon as possible".
   */
  runAt?: Date | string | number;
  /**
   * Dedupe key, scoped to (job name, tenant). Adapters/runners that can
   * dedupe will drop a second enqueue/delivery with the same key;
   * transports that cannot still deliver at-least-once, so handlers
   * stay idempotent regardless. Choose a key that names the logical
   * operation, e.g. `welcome-email:${userId}`.
   */
  idempotencyKey?: string;
  /** Per-enqueue retry overrides, layered over the definition policy. */
  retry?: JobRetryPolicy;
  /** Caller-supplied envelope id. Default: generated UUID. */
  jobId?: string;
}

export interface EnqueueResult {
  id: string;
  name: string;
  tenantId?: string;
  /** ISO time first delivery is scheduled for, when delayed/scheduled. */
  runAt?: string;
  /**
   * True when the adapter recognised the `idempotencyKey` and dropped
   * this enqueue as a duplicate (the original is the one that runs).
   */
  deduplicated?: boolean;
}

/** One item of a batch enqueue. */
export interface EnqueueBatchItem<TPayload = unknown> {
  job: JobDefinition<TPayload, any> | string;
  payload: TPayload;
  options?: EnqueueOptions;
}

let fallbackIdCounter = 0;

/** Default envelope id: `crypto.randomUUID` where available. */
export function createJobId(): string {
  const cryptoObject = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (typeof cryptoObject?.randomUUID === "function") return cryptoObject.randomUUID();
  fallbackIdCounter += 1;
  return `job-${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}-${Math.floor(
    Math.random() * 0xffffffff
  ).toString(36)}`;
}

export interface CreateJobEnvelopeOptions extends EnqueueOptions {
  /** Deployment tenancy (single-tenant bucket stamping). */
  tenancy?: PluginTenancyOptions;
  /** Clock override (epoch ms), for tests. */
  now?: number;
}

/**
 * Builds (and fully validates) the envelope for one enqueue, plus the
 * transport delay. Pure: the same inputs produce the same envelope,
 * which is what makes producer/consumer contract tests possible.
 * Throws {@link JobTenantError} / {@link JobDefinitionError} on any
 * invalid input — nothing is enqueued half-validated.
 */
export function createJobEnvelope<TPayload>(
  job: JobDefinition<TPayload, any> | string,
  payload: TPayload,
  options: CreateJobEnvelopeOptions = {}
): { envelope: JobEnvelope<TPayload>; delayMs: number } {
  const definition: JobDefinition<TPayload, any> =
    typeof job === "string" ? { name: job } : job;
  validateDefinition(definition);
  if (payload === undefined) {
    throw new JobDefinitionError(
      `Job "${definition.name}": payload is required (use null for a payload-less job).`
    );
  }
  assertJsonSafeJobValue(payload, `Job "${definition.name}" payload`);
  if (options.context?.metadata !== undefined) {
    assertJsonSafeJobValue(options.context.metadata, `Job "${definition.name}" context.metadata`);
  }
  if (options.delayMs !== undefined && options.runAt !== undefined) {
    throw new JobDefinitionError(
      `Job "${definition.name}": pass delayMs or runAt, not both.`
    );
  }
  const now = options.now ?? Date.now();
  let delayMs = 0;
  if (options.delayMs !== undefined) {
    if (!Number.isFinite(options.delayMs) || options.delayMs < 0) {
      throw new JobDefinitionError(
        `Job "${definition.name}": delayMs must be a finite number >= 0.`
      );
    }
    delayMs = Math.round(options.delayMs);
  } else if (options.runAt !== undefined) {
    const runAtMs =
      options.runAt instanceof Date
        ? options.runAt.getTime()
        : typeof options.runAt === "number"
          ? options.runAt
          : Date.parse(options.runAt);
    if (!Number.isFinite(runAtMs)) {
      throw new JobDefinitionError(
        `Job "${definition.name}": runAt is not a valid date/time.`
      );
    }
    delayMs = Math.max(0, Math.round(runAtMs - now));
  }
  const idempotencyKey = options.idempotencyKey?.trim();
  if (options.idempotencyKey !== undefined && !idempotencyKey) {
    throw new JobDefinitionError(
      `Job "${definition.name}": idempotencyKey must be a non-empty string when given.`
    );
  }
  const tenantId = resolveJobTenantId(definition, options, options.tenancy);
  const retry = resolveJobRetryPolicy(definition.retry, options.retry);
  const context: JobContext = { ...options.context };
  if (tenantId !== undefined) context.tenantId = tenantId;
  else delete context.tenantId;

  const envelope: JobEnvelope<TPayload> = {
    v: 1,
    id: options.jobId?.trim() || createJobId(),
    name: definition.name,
    payload,
    ...(tenantId !== undefined ? { tenantId } : {}),
    context,
    ...(idempotencyKey ? { idempotencyKey } : {}),
    attempt: 1,
    maxAttempts: retry.maxAttempts,
    retry,
    enqueuedAt: new Date(now).toISOString(),
    ...(delayMs > 0 ? { runAt: new Date(now + delayMs).toISOString() } : {}),
  };
  return { envelope, delayMs };
}

/**
 * Validates an untrusted value as a job envelope (consumer side: the
 * body came off a queue, possibly written by an older/newer producer).
 * Returns the envelope or throws a non-retryable {@link JobError} —
 * a malformed message will still be malformed on redelivery, so the
 * runner dead-letters it instead of looping.
 */
export function parseJobEnvelope(value: unknown): JobEnvelope<any> {
  const invalid = (reason: string): JobError =>
    new JobError(`Invalid job envelope: ${reason}`, {
      code: "JOB_ENVELOPE_INVALID",
      retryable: false,
    });
  if (!isPlainObject(value)) throw invalid("expected a plain object.");
  if (value.v !== 1) throw invalid(`unsupported version ${JSON.stringify(value.v)} (expected 1).`);
  if (typeof value.id !== "string" || value.id === "") throw invalid("missing id.");
  if (typeof value.name !== "string" || !JOB_NAME_PATTERN.test(value.name)) {
    throw invalid("missing or invalid name.");
  }
  if (!("payload" in value)) throw invalid("missing payload.");
  const attempt = typeof value.attempt === "number" ? value.attempt : 1;
  const retry = (() => {
    try {
      return resolveJobRetryPolicy(
        isPlainObject(value.retry) ? (value.retry as JobRetryPolicy) : undefined
      );
    } catch {
      throw invalid("invalid retry policy.");
    }
  })();
  const maxAttempts =
    typeof value.maxAttempts === "number" && Number.isInteger(value.maxAttempts)
      ? value.maxAttempts
      : retry.maxAttempts;
  if (maxAttempts < 1) throw invalid("maxAttempts must be >= 1.");
  const tenantId = normalizeTenantId(
    typeof value.tenantId === "string" || typeof value.tenantId === "number"
      ? value.tenantId
      : undefined
  );
  const context = isPlainObject(value.context) ? (value.context as JobContext) : {};
  // Envelope tenant is authoritative; a context claiming another tenant
  // is a corrupted/forged message, never something to reconcile quietly.
  const contextTenantId = normalizeTenantId(context.tenantId);
  if (contextTenantId !== undefined && contextTenantId !== tenantId) {
    throw invalid("context.tenantId does not match the envelope tenant.");
  }
  return {
    v: 1,
    id: value.id,
    name: value.name,
    payload: value.payload,
    ...(tenantId !== undefined ? { tenantId } : {}),
    context: tenantId !== undefined ? { ...context, tenantId } : { ...context },
    ...(typeof value.idempotencyKey === "string" && value.idempotencyKey !== ""
      ? { idempotencyKey: value.idempotencyKey }
      : {}),
    attempt: Math.max(1, Math.floor(attempt)),
    maxAttempts,
    retry: { ...retry, maxAttempts },
    enqueuedAt:
      typeof value.enqueuedAt === "string" ? value.enqueuedAt : new Date(0).toISOString(),
    ...(typeof value.runAt === "string" ? { runAt: value.runAt } : {}),
  };
}

// ---------------------------------------------------------------------------
// Queue transport (QueueAdapter)
// ---------------------------------------------------------------------------

/** Options the client hands the adapter for one send. */
export interface QueueSendOptions {
  /** Delay before first delivery, ms (0 = immediate). */
  delayMs: number;
}

export interface QueueSendResult {
  /** Envelope id the adapter accepted (the original's id when deduped). */
  id: string;
  /** True when the adapter dropped this send as an idempotency duplicate. */
  deduplicated?: boolean;
}

/** One entry of an adapter batch send. */
export interface QueueSendBatchEntry {
  envelope: JobEnvelope<any>;
  delayMs: number;
}

/**
 * Pluggable queue transport. Implement this against the queue you
 * already run — Cloudflare Queues and an in-memory adapter ship in
 * `@honocube/jobs`; Redis (BullMQ), Kafka, SQS, … are a short
 * developer-implemented adapter (see the jobs guide).
 *
 * Contract for implementers:
 *
 * - `send` must durably accept the envelope or throw. Throwing means
 *   "not enqueued" — the caller sees the failure and can retry the
 *   enqueue; silently dropping is never acceptable.
 * - Honour `delayMs` as closely as the transport allows (second
 *   granularity is fine). If the transport cannot delay at all, throw
 *   for `delayMs > 0` rather than delivering early.
 * - Delivery is at-least-once; do not promise more. If the transport
 *   can dedupe on `envelope.idempotencyKey` (scoped to name + tenant),
 *   do so and report `deduplicated: true` with the original id.
 * - Consumption is transport-shaped (a Workers `queue` handler, a
 *   Redis worker loop, a Kafka consumer), so it is not part of this
 *   interface: the consumer feeds each message to the job runner as a
 *   {@link JobDelivery} with its native ack/retry mapped through.
 */
export interface QueueAdapter {
  /** Adapter name for diagnostics, e.g. `"cloudflare-queues"`, `"memory"`. */
  readonly name: string;
  send(
    envelope: JobEnvelope<any>,
    options: QueueSendOptions
  ): Promise<QueueSendResult>;
  /**
   * Optional batch send. When absent the client falls back to parallel
   * `send` calls. Results align by index with `entries`.
   */
  sendBatch?(entries: readonly QueueSendBatchEntry[]): Promise<QueueSendResult[]>;
}

/**
 * The enqueue-side client (`createJobs` in `@honocube/jobs`).
 * `enqueue` validates tenant/payload/schedule before the adapter is
 * touched, so a rejected enqueue never reaches the transport.
 */
export interface Jobs {
  readonly adapter: QueueAdapter;
  readonly registry: JobRegistry;
  enqueue<TPayload>(
    job: JobDefinition<TPayload, any>,
    payload: TPayload,
    options?: EnqueueOptions
  ): Promise<EnqueueResult>;
  enqueue(
    name: string,
    payload: unknown,
    options?: EnqueueOptions
  ): Promise<EnqueueResult>;
  enqueueBatch(items: readonly EnqueueBatchItem<any>[]): Promise<EnqueueResult[]>;
}

// ---------------------------------------------------------------------------
// Dispatch (consumer side)
// ---------------------------------------------------------------------------

/**
 * One delivery as the runner sees it: the raw body plus the transport's
 * ack/retry mapped to two callbacks. Exactly one of `ack`/`retry` is
 * called per dispatch, exactly once.
 */
export interface JobDelivery {
  /** Raw message body; validated with {@link parseJobEnvelope}. */
  body: unknown;
  /**
   * Transport-reported attempt count (1-based), when the transport
   * tracks it (Cloudflare `message.attempts`). The runner uses
   * `max(envelope.attempt, attempts)`.
   */
  attempts?: number;
  /** Mark the delivery done; the transport must not redeliver it. */
  ack(): void | Promise<void>;
  /**
   * Ask the transport to redeliver after `delayMs`. Transports with
   * second granularity round up. If the transport has its own retry
   * ceiling/dead-letter queue, align it so it does not cut in before
   * the job's `maxAttempts`.
   */
  retry(options?: { delayMs?: number }): void | Promise<void>;
}

export type JobDispatchStatus = "completed" | "retry" | "dead-letter" | "duplicate";

export type JobDeadLetterReason =
  | "invalid-envelope"
  | "unknown-job"
  | "tenant-required"
  | "non-retryable"
  | "max-attempts";

/** Outcome of dispatching one delivery. Also the dead-letter record. */
export interface JobDispatchResult {
  status: JobDispatchStatus;
  /** Envelope id/name/tenant when the envelope parsed far enough. */
  jobId?: string;
  name?: string;
  tenantId?: string;
  attempt: number;
  maxAttempts?: number;
  /** Backoff delay passed to `retry`, when `status` is `"retry"`. */
  delayMs?: number;
  /** Why the job dead-lettered, when `status` is `"dead-letter"`. */
  reason?: JobDeadLetterReason;
  /** Handler/parse error message, when there was one. */
  error?: string;
  envelope?: JobEnvelope<any>;
}

/**
 * Dispatch-side dedupe store. `claim` returns true exactly once per key
 * (within its TTL) — the runner acks later deliveries of the same
 * idempotency key as `"duplicate"` without running the handler. On a
 * retryable handler failure the runner `release`s the claim so the
 * scheduled retry can actually run.
 *
 * This is guidance, not magic: on Cloudflare Queues (at-least-once, no
 * built-in dedupe) back this with KV/D1/a Durable Object if duplicate
 * execution is expensive; otherwise make the handler itself idempotent
 * (unique constraints, upserts) and skip the store. The claim and the
 * handler's side effects are not atomic either way.
 */
export interface JobIdempotencyStore {
  claim(key: string): boolean | Promise<boolean>;
  release?(key: string): void | Promise<void>;
}

/** Dedupe key scoping: same key in another job/tenant is a different job. */
export function jobIdempotencyScopeKey(
  envelope: Pick<JobEnvelope<any>, "name" | "tenantId" | "idempotencyKey">
): string | undefined {
  if (!envelope.idempotencyKey) return undefined;
  return `${envelope.name}\u0000${envelope.tenantId ?? ""}\u0000${envelope.idempotencyKey}`;
}
