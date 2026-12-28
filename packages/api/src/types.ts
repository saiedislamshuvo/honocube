import type { Context, MiddlewareHandler, Hono } from "hono";
import type { MergeSchemaPath, Schema } from "hono/types";
import type { DatabaseAdapter, DatabaseStrategy } from "./data/base.js";
import type { ResourceMethodName } from "./kernel/method-registry.js";

export type { ResourceMethodName, ResourceOperationName } from "./kernel/method-registry.js";
import type { DomainManager, DomainMapping, DomainType, ColumnMapping } from "@honocube/contracts";
import type { WriteGuardField } from "./schema/write-guard.js";

// Shared contracts live in @honocube/contracts (RFC 0003 Phase 2.1). The
// names below are re-exported here — their one api-side re-export home — so
// `export * from "./types.js"` keeps the public surface unchanged. Imported
// as well because the api-only interfaces below reference them.
import type {
  RealtimeEvent,
  AppCache,
  RateLimitResult,
  RateLimitStore,
  RateLimiter,
  AppStorage,
  IdempotencyResponse,
  IdempotencyRecord,
  IdempotencyStorage,
  IdempotencyClaimResult,
  NamingSeriesCounter,
  AuditFieldDiff,
  AuditAction,
  AuditEntry,
  ImportMode,
  ImportReport,
  ImportRowError,
  OutboxEvent,
  OutboxStatus,
  OutboxRecord,
  OutboxStore,
  OutboxEnlistment,
  WebhookEndpointConfig,
  WebhookEndpoint,
  WebhookDeliveryRecord,
  Plugin,
  PluginContext,
  PluginCapabilities,
  PluginAuthorization,
  PluginRouteOptions,
  RuntimeKind,
  RuntimeStateConfig,
} from "@honocube/contracts";

export type {
  Plugin,
  PluginContext,
  PluginApp,
  PluginCapabilities,
  PluginAuthorization,
  PluginRouteOptions,
  PluginRouteCapability,
  PluginResourceInfo,
  PluginEventBus,
  PluginRequestContext,
  PluginApiVersion,
  RealtimeEvent,
  AppCache,
  RateLimitResult,
  RateLimitStore,
  RateLimiter,
  AppStorage,
  IdempotencyResponse,
  IdempotencyRecord,
  IdempotencyStorage,
  IdempotencyClaimResult,
  NamingSeriesCounter,
  AuditFieldDiff,
  AuditAction,
  AuditEntry,
  ImportMode,
  ImportReport,
  ImportRowError,
  ImportSheetConfig,
  ImportDefinition,
  OutboxEvent,
  OutboxStatus,
  OutboxRecord,
  OutboxStore,
  OutboxEnlistment,
  WebhookEndpointConfig,
  WebhookEndpoint,
  WebhookDeliveryRecord,
  RuntimeKind,
  MemoryStorePolicy,
  RuntimeStateConfig,
  MemoryStoreSource,
  MemoryStoreTag,
} from "@honocube/contracts";

export {
  definePlugin,
  createPluginRouteGuard,
  PLUGIN_API_VERSION,
  assertStoreChoice,
  assertNonAtomicStrategy,
  assertRuntimeConfig,
  tagMemoryStore,
  isMemoryStore,
  memoryStoreTag,
  memoryStoreCode,
  resetMemoryStoreWarnings,
  MemoryStoreError,
  MEMORY_STORE_TAG,
} from "@honocube/contracts";

export type ApiErrorStatus = 400 | 401 | 403 | 404 | 409 | 412 | 422 | 429 | 500 | 501 | 503;

/**
 * The Standard Schema interface (version 1).
 *
 * Zod 3.25+, Zod 4, Valibot and ArkType all implement it, so a validator
 * written with any of them can be handed to the framework. The framework
 * checks the protocol instead of the constructor: an `instanceof` check
 * breaks as soon as two copies of the same library end up in the dependency
 * tree, and it would tie the framework to a single validation library.
 *
 * The interface is declared here rather than imported from
 * `@standard-schema/spec` so that the published package keeps no dependency
 * on a validation library.
 */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": StandardSchemaV1.Props<Input, Output>;
}

export declare namespace StandardSchemaV1 {
  interface Props<Input = unknown, Output = Input> {
    /** The version number of the standard. */
    readonly version: 1;
    /** The vendor name of the schema library. */
    readonly vendor: string;
    /** Inferred types associated with the schema. */
    readonly types?: Types<Input, Output> | undefined;
    /** Validates an unknown input value. */
    readonly validate: (
      value: unknown,
      options?: { libraryOptions?: Record<string, unknown> | undefined } | undefined
    ) => Result<Output> | Promise<Result<Output>>;
  }

  interface Types<Input = unknown, Output = Input> {
    readonly input: Input;
    readonly output: Output;
  }

  type Result<Output> = SuccessResult<Output> | FailureResult;

  interface SuccessResult<Output> {
    readonly value: Output;
    readonly issues?: undefined;
  }

  interface FailureResult {
    readonly issues: ReadonlyArray<Issue>;
  }

  interface Issue {
    readonly message: string;
    readonly path?: ReadonlyArray<PropertyKey | PathSegment> | undefined;
  }

  interface PathSegment {
    readonly key: PropertyKey;
  }

  type InferInput<Schema extends StandardSchemaV1> = NonNullable<Schema["~standard"]["types"]>["input"];
  type InferOutput<Schema extends StandardSchemaV1> = NonNullable<Schema["~standard"]["types"]>["output"];
}

/**
 * Helper to infer the select type from a table (Drizzle compatible)
 */
export type InferSelect<T> = T extends { $inferSelect: infer S } ? S : unknown;

/**
 * Helper to infer the insert type from a table (Drizzle compatible)
 */
export type InferInsert<T> = T extends { $inferInsert: infer I } ? I : unknown;

/**
 * Lifecycle hooks. Pipeline order per record is fixed:
 * authorize -> FLAC sanitize -> workflow/naming/tenant -> validator
 * -> before-hook -> re-sanitize -> unique/reference checks -> write.
 * A before-hook therefore receives validated, normalized data (guard
 * hooks never re-check raw scalars) and its return value is
 * re-sanitized (FLAC/tenant/workflow) but not re-validated — hooks
 * are trusted server code and may set `hidden`/`writeOnly` secrets.
 * Batch hooks (`beforeBatchCreate` etc.) run once before any unit is
 * prepared and receive the raw batch, so they can see sibling rows;
 * records they substitute are prepared from scratch.
 */
export interface ResourceHooks<
  TSelect = unknown,
  TInsert = unknown,
  Env extends Record<string, unknown> = Record<string, unknown>,
  AppContext = any
> {
  beforeFetch?: (c: Context<{ Bindings: Env }>, params: { list?: boolean; detailId?: string | number; slug?: string }, appContext: AppContext) => Promise<void> | void;
  afterFetch?: (rows: TSelect[], c: Context<{ Bindings: Env }>, appContext: AppContext) => Promise<TSelect[]> | TSelect[];
  beforeCreate?: (data: TInsert, c: Context<{ Bindings: Env }>, tx: DatabaseAdapter<any, any, any>, appContext: AppContext, batchStmts?: any[]) => Promise<TInsert | void> | TInsert | void;
  afterCreate?: (record: TSelect, c: Context<{ Bindings: Env }>, tx: DatabaseAdapter<any, any, any>, appContext: AppContext) => Promise<void> | void;
  beforeUpdate?: (id: string | number, data: Partial<TInsert>, c: Context<{ Bindings: Env }>, tx: DatabaseAdapter<any, any, any>, appContext: AppContext, batchStmts?: any[]) => Promise<Partial<TInsert> | void> | Partial<TInsert> | void;
  afterUpdate?: (record: TSelect, c: Context<{ Bindings: Env }>, tx: DatabaseAdapter<any, any, any>, appContext: AppContext) => Promise<void> | void;
  beforeDelete?: (id: string | number, c: Context<{ Bindings: Env }>, tx: DatabaseAdapter<any, any, any>, appContext: AppContext, batchStmts?: any[]) => Promise<void> | void;
  afterDelete?: (id: string | number, c: Context<{ Bindings: Env }>, tx: DatabaseAdapter<any, any, any>, appContext: AppContext) => Promise<void> | void;
  
  // Batch Hooks
  beforeBatchCreate?: (records: TInsert[], c: Context<{ Bindings: Env }>, tx: DatabaseAdapter<any, any, any>, appContext: AppContext, batchStmts?: any[]) => Promise<TInsert[] | void> | TInsert[] | void;
  afterBatchCreate?: (records: TSelect[], c: Context<{ Bindings: Env }>, tx: DatabaseAdapter<any, any, any>, appContext: AppContext) => Promise<void> | void;
  beforeBatchUpdate?: (ids: (string | number)[], data: Partial<TInsert>, c: Context<{ Bindings: Env }>, tx: DatabaseAdapter<any, any, any>, appContext: AppContext, batchStmts?: any[]) => Promise<{ ids: (string | number)[], data: Partial<TInsert> } | void> | { ids: (string | number)[], data: Partial<TInsert> } | void;
  afterBatchUpdate?: (ids: (string | number)[], c: Context<{ Bindings: Env }>, tx: DatabaseAdapter<any, any, any>, appContext: AppContext) => Promise<void> | void;
  beforeBatchDelete?: (ids: (string | number)[], c: Context<{ Bindings: Env }>, tx: DatabaseAdapter<any, any, any>, appContext: AppContext, batchStmts?: any[]) => Promise<(string | number)[] | void> | (string | number)[] | void;
  afterBatchDelete?: (ids: (string | number)[], c: Context<{ Bindings: Env }>, tx: DatabaseAdapter<any, any, any>, appContext: AppContext) => Promise<void> | void;

  // Import Hooks
  beforeImport?: (rows: Record<string, unknown>[], c: Context<{ Bindings: Env }>, tx: DatabaseAdapter<any, any, any>, appContext: AppContext, params: { dryRun: boolean; mode: ImportMode }) => Promise<Record<string, unknown>[]> | Record<string, unknown>[];
  afterImport?: (results: { creates: unknown[]; updates: unknown[]; unchanged: unknown[]; errors: unknown[] }, c: Context<{ Bindings: Env }>, tx: DatabaseAdapter<any, any, any>, appContext: AppContext, params: { dryRun: boolean; mode: ImportMode }) => Promise<void> | void;
}

export interface AppLogger {
  info: (message: string, ...meta: unknown[]) => void;
  warn: (message: string, ...meta: unknown[]) => void;
  error: (message: string, error?: unknown, ...meta: unknown[]) => void;
  debug: (message: string, ...meta: unknown[]) => void;
}


/** One structured request observation (observability hooks). */
export interface RequestObservation {
  requestId: string;
  resource: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  slow: boolean;
  error?: string;
}

/**
 * Observability (opt-in, no vendor): structured request timing via
 * the AppLogger plus developer metrics/tracing sinks. Absent = off.
 */
export interface ObservabilityConfig {
  /** Slow-request threshold in ms. Default 1000. */
  slowMs?: number;
  /** Log through AppLogger (info/warn slow/error). Default true. */
  log?: boolean;
  onRequest?: (observation: RequestObservation) => void;
  onSlowRequest?: (observation: RequestObservation) => void;
  onError?: (observation: RequestObservation, error: unknown) => void;
}

export type RateLimitKeyBy = "ip" | "tenant" | "user" | "api-key" | "tenant-user";

export interface RateLimitConfig<
  Env extends Record<string, unknown> = Record<string, unknown>,
  AppContext = any
> {
  /** Opt-in: no rateLimit config = off. `enabled: false` on a resource disables an inherited app limit. */
  enabled?: boolean;
  limit: number;
  /**
   * Counter identity. Default "ip" (path+ip). "tenant"/"user" read
   * tenantId/userId (or id) from appContext; "api-key" hashes the
   * x-api-key header (never stored raw); missing identity falls
   * back to ip so anonymous traffic is still limited.
   */
  keyBy?: RateLimitKeyBy;
  window?: string; // e.g., '1m', '1h'
  windowMs?: number; // e.g., 60000
  key?: (c: Context<{ Bindings: Env }>, appContext: AppContext) => string | Promise<string>;
  keyGenerator?: (c: Context<{ Bindings: Env }>, appContext: AppContext) => string | Promise<string>;
  store?: RateLimitStore;
  cost?: (c: Context<{ Bindings: Env }>) => number;
}

export interface ResourceEvent<AppContext = any> {
  type: "create" | "update" | "delete" | "batch-update" | "batch-delete" | "import" | "restore";
  resource: string;
  data?: unknown;
  ids?: (string | number)[];
  appContext: AppContext;
}


export type EventBusSubscriber = (event: RealtimeEvent) => void;

export interface EventBusSubscriptionFilter {
  resource?: string | string[];
  type?: string | string[];
  tenantId?: string;
  tenantIds?: string[];
  tenantFilterRequired?: boolean;
}

export interface EventBus {
  publish(event: Omit<RealtimeEvent, "id" | "timestamp"> & Partial<Pick<RealtimeEvent, "id" | "timestamp">>): Promise<void> | void;
  subscribe(filterOrChannel: string | EventBusSubscriptionFilter, subscriber: EventBusSubscriber): () => void;
  subscriberCount(channel?: string): number;
}

export type TenantId = string | number;
export type TenancyValue = TenantId | TenantId[] | null | undefined;

export interface TenancyHierarchyConfig<
  Env extends Record<string, unknown> = Record<string, unknown>,
  AppContext = any
> {
  /**
   * Resolves the parent company / holding tenant ID for a given tenant ID.
   * Can return a single parent ID or an array of ancestor IDs.
   */
  getParentId?: (
    tenantId: TenantId,
    c: Context<{ Bindings: Env }>,
    appContext: AppContext
  ) => Promise<TenantId | TenantId[] | null | undefined> | TenantId | TenantId[] | null | undefined;

  /**
   * Resolves direct or recursive subsidiary / child tenant IDs for a given holding tenant ID.
   */
  getSubsidiaryIds?: (
    tenantId: TenantId,
    c: Context<{ Bindings: Env }>,
    appContext: AppContext
  ) => Promise<TenantId[]> | TenantId[];

  /**
   * Authorizes an explicit `includeSubsidiaries=true` request. By default such
   * expansion is allowed only on master-data resources, not arbitrary tenant
   * data. Called per resolved tenant membership; false denies expansion.
   */
  authorizeSubsidiaryExpansion?: (
    tenantId: TenantId,
    c: Context<{ Bindings: Env }>,
    appContext: AppContext
  ) => Promise<boolean> | boolean;

  /**
   * Global default for whether child subsidiaries automatically inherit master data from parent tenants.
   */
  allowHoldingInheritance?: boolean;
}

export interface TenancyConfig<
  Env extends Record<string, unknown> = Record<string, unknown>,
  AppContext = any
> {
  /**
   * Column name on database tables holding the tenant/organization identifier.
   * Default: "tenantId"
   */
  field?: string;

  /**
   * Resolves the active tenant ID from request context.
   * Can return:
   * - A single string/number (single tenant)
   * - An array of strings/numbers (holding company / multiple orgs)
   * - `null` / `undefined` (unauthenticated / missing tenant)
   */
  resolve?: (
    c: Context<{ Bindings: Env }>,
    appContext: AppContext
  ) => Promise<TenancyValue> | TenancyValue;

  /**
   * Whether to enforce tenancy. When true (default), any request where tenant
   * resolution returns null/undefined is rejected with 400 TENANT_REQUIRED (unless bypassed).
   * Default: true
   */
  enforce?: boolean | ((c: Context<{ Bindings: Env }>, appContext: AppContext) => boolean);

  /**
   * Custom predicate to determine whether the current request is allowed to bypass
   * tenant isolation (e.g. for superadmin global views).
   */
  bypass?: (
    c: Context<{ Bindings: Env }>,
    appContext: AppContext
  ) => Promise<boolean> | boolean;

  /**
   * Custom error message when tenant resolution fails.
   */
  errorMessage?: string;

  /**
   * Multi-company holding hierarchy and parent-subsidiary relationship resolver.
   */
  hierarchy?: TenancyHierarchyConfig<Env, AppContext>;

  /**
   * Domain manager for host-based multi-tenant routing (create it with
   * `@honocube/domains` — the kernel consumes it as a port). The host
   * only selects among tenants the caller already belongs to: with no
   * membership evidence (resolver answer or tenant claims on the
   * context) the host tenant is never adopted (403
   * TENANT_MEMBERSHIP_REQUIRED); a host outside the membership is 403
   * TENANT_HOST_MISMATCH.
   */
  domains?: DomainManager;
  domainManager?: DomainManager;

  /**
   * Tenant timezone (IANA name) for date-sensitive generation such as
   * naming-series date tokens. A string, or a resolver receiving the
   * app context and tenant value. Falls back to UTC when unset.
   */
  timezone?: string | ((appContext: AppContext, tenantId?: string | number | null) => string | undefined | Promise<string | undefined>);
  /**
   * Trust forwarded headers (`x-forwarded-host` for host-based tenant
   * selection, `x-forwarded-for` / `cf-connecting-ip` / `x-real-ip`
   * for rate-limit keys and audit IPs). Default false. Enable only
   * behind a proxy that overwrites these headers; otherwise any client
   * can spoof another tenant's host (H1).
   */
  trustProxy?: boolean;
}

export interface ResourceTenancyConfig {
  /**
   * Column name on this resource's table for tenant identification (overrides global default).
   */
  field?: string;
  /**
   * When true, skips tenancy enforcement and filtering for this resource (shared/global table).
   */
  skip?: boolean;
  /**
   * When true, queries by subsidiary tenants automatically include records from parent holding tenants.
   * Perfect for central master catalogs (tax codes, units of measurement, product categories, brands).
   */
  inheritFromParent?: boolean;
  /**
   * Alias for inheritFromParent. Marks this resource as shared hierarchical master data.
   */
  masterData?: boolean;
  /**
   * Veto for downstream sync. The route mounts only when
   * `"sync-downstream"` is named in `methods` (hierarchy /
   * inheritFromParent / masterData / `allowDownstreamSync: true` alone
   * mount nothing); `false` additionally refuses startup when the
   * method is selected.
   */
  allowDownstreamSync?: boolean;
}


export interface ScopedWithConfig {
  /**
   * Relations to load on list queries (`GET /`).
   * Set to `false` to disable relation joins on list queries.
   */
  list?: Record<string, unknown> | false;

  /**
   * Relations to load on detail queries (`GET /:id`).
   * Also serves as the default fallback for `slug` queries and mutation reloads unless overridden.
   */
  detail?: Record<string, unknown> | false;

  /**
   * Relations to load on slug queries (`GET /:slugField/:value`).
   * Defaults to `detail` if omitted. Set to `false` to disable relation joins on slug queries.
   */
  slug?: Record<string, unknown> | false;
}

export type ResourceWithConfig = Record<string, unknown> | ScopedWithConfig;


export type FieldRule<AppContext = any, TRecord = any> = {
  /**
   * Exact decimal money/quantity field: value is a string-backed
   * DecimalString end to end (never a float). Writes are validated
   * and normalized in the shared pipeline; invalid values are 400.
   * Column: PG numeric(precision,scale), MySQL decimal(...), SQLite text.
   */
  type?: "decimal";
  precision?: number;
  scale?: number;
  /**
   * Controls read access for this field.
   * - `true`: anyone authorized to access the resource can read the field.
   * - `false`: field is hidden/stripped from all read responses.
   * - `string[]`: allowed roles (matched against `auth.getRole` or context role).
   * - `string`: required permission name (evaluated via `auth.can`).
   * - `(appContext: AppContext, record: TRecord) => boolean | Promise<boolean>`: dynamic ownership/predicate function.
   */
  read?: boolean | string | string[] | ((appContext: AppContext, record: TRecord) => boolean | Promise<boolean>);

  /**
   * Optional masking replacement when read access is denied.
   * If omitted, the field is stripped completely from the response.
   * - `string`: static replacement string (e.g. `"***"`).
   * - `(val: any) => any`: dynamic masking function (e.g. `(v) => \`***\${v.slice(-4)}\``).
   */
  mask?: string | ((value: unknown) => unknown);

  /**
   * Controls write access for this field on `create`, `update`, `batch-update`, and `import`.
   * - `true`: anyone authorized to access the resource can write the field.
   * - `false`: field cannot be written by clients.
   * - `string[]`: allowed roles.
   * - `string`: required permission name.
   * - `(appContext: AppContext, record?: TRecord) => boolean | Promise<boolean>`: dynamic predicate function.
   */
  write?: boolean | string | string[] | ((appContext: AppContext, record?: TRecord) => boolean | Promise<boolean>);
};

export type FieldViolationStrategy = "strip" | "reject";

export type ComputedFieldResolver<TRecord = any, AppContext = any, TResult = any> = (
  record: TRecord,
  c?: Context,
  appContext?: AppContext
) => TResult | Promise<TResult>;

export interface ComputedFieldConfig<TRecord = any, AppContext = any, TResult = any> {
  /**
   * The calculation function to produce the virtual field value.
   * Can be synchronous or asynchronous.
   */
  resolve: ComputedFieldResolver<TRecord, AppContext, TResult>;

  /**
   * Optional restriction on which methods evaluate this computed field.
   * - `["detail"]`: only evaluated on single-record lookups (detail, slug, update response).
   * - `["list"]`: only evaluated on list queries.
   * Defaults to evaluating on all read methods (`["list", "detail"]`).
   */
  methods?: ("list" | "detail")[];

  /**
   * Fallback value returned if the resolver throws an error.
   * If omitted, errors are logged and the field value falls back to null.
   */
  fallback?: unknown;

  /**
   * Optional description for documentation or schema introspection.
   */
  description?: string;
}

export type ComputedFieldDefinition<TRecord = any, AppContext = any, TResult = any> =
  | ComputedFieldResolver<TRecord, AppContext, TResult>
  | ComputedFieldConfig<TRecord, AppContext, TResult>;




export interface IdempotencyConfig {
  enabled?: boolean;
  ttlMs?: number; // default 24h (86400000ms)
  /**
   * Storage port. The implicit default is the in-memory storage, which
   * fails fast under a declared workers/node-multi runtime. For a
   * shared deployment pass the shipped SQLite/D1 store —
   * `createSqliteIdempotencyStorage(adapter)` over the
   * `idempotency_keys` table (`declareSqliteIdempotencyTable`) —
   * or implement `claim/complete/release` over your own database;
   * reference SQL is in the README "Idempotency storage" section.
   */
  storage?: IdempotencyStorage;
  /**
   * In-flight claim lease: a crashed request's claim can be reclaimed
   * after this long instead of locking the key for the full TTL.
   * Default: min(ttlMs, 60s).
   */
  leaseMs?: number;
  /**
   * Explicit opt-in for a pre-P0.2 storage implementing only get/set
   * (non-atomic claim). Without it, such a storage throws at startup:
   * two concurrent requests could both execute. Default false.
   */
  allowLegacyStorage?: boolean;
}

/**
 * Atomicity configuration (P0.2). CAS-bearing writes (update/delete/
 * restore with a version, workflow-state or scope predicate) are either
 * executed inside a real interactive transaction, guarded inside the
 * driver batch, or refused loudly before anything is prepared.
 */
export interface AtomicityConfig {
  /**
   * Declare that the `write_guards` table exists (see the
   * schema factories / README DDL) so CAS writes may run on batch
   * drivers without interactive transactions (D1, neon-http). A guard
   * statement aborts the whole batch on a CAS mismatch. `true` uses the
   * default table name. Without it, such drivers refuse CAS writes
   * with ATOMIC_BATCH_GUARD_REQUIRED.
   */
  writeGuard?:
    | boolean
    | {
        /**
         * Guard table object (typed path; enables `columns` mapping
         * for renamed columns) or plain table name assuming canonical
         * `(id, ok)` columns. Default "write_guards".
         */
        table?: string | Record<string, unknown>;
        /** Canonical field -> JS property name on `table`. */
        columns?: ColumnMapping<WriteGuardField>;
        /** Optional prefix for the default/string guard table name. */
        tablePrefix?: string;
      };
  /**
   * Throw instead of warn+defer when an outbox sink cannot enlist its
   * insert in the write batch (batch strategy). Default false: the sink
   * is deferred to after-commit so a failed batch persists no orphan.
   */
  strictOutboxEnlistment?: boolean;
  /** Naming counter table name. Default "naming_counters". */
  namingCounterTable?: string;
}

export interface OpenApiDocsConfig {
  enabled?: boolean;
  /**
   * Guards the docs UI and spec routes. Fail-closed: when docs are enabled
   * without `authorize` and without `public: true`, both routes answer 403.
   */
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
  /** Explicitly serve docs/spec without authorization. Default: false. */
  public?: boolean;
  path?: string;
  specPath?: string;
  title?: string;
  version?: string;
  description?: string;
  specUrl?: string;
  /**
   * Self-hosted Scalar script URL (e.g. "/assets/scalar.js"). When
   * omitted the docs page is fully self-contained: a built-in viewer
   * renders the spec with no external request (no CDN), so /docs
   * works offline and under a strict CSP. Set this only to opt into
   * the Scalar renderer from an origin you control.
   */
  scriptUrl?: string;
  include?: string[];
}

export interface ApiOptions {
  version?: string;
  docs?: boolean | OpenApiDocsConfig;
  /** Plugins mounted at composition (also forwarded from createApp). */
  plugins?: Plugin[];
  /** Realtime event bus (also forwarded from createApp). */
  eventBus?: EventBus;
  /** Declared deployment shape for standalone defineApi (P0.6);
   * createApp's runtime takes precedence when both are set. */
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
}

export interface PaginationMeta {
  total: number;
  limit: number;
  page?: number;
  totalPages?: number;
  nextCursor?: string | null;
  prevCursor?: string | null;
  hasNext?: boolean;
  hasPrev?: boolean;
}

export type ResourceSchema<TSelect = any, TInsert = any> = {
  "/": {
    $get: {
      input: {
        query?: {
          limit?: string;
          page?: string;
          cursor?: string;
          after?: string;
          before?: string;
          sort?: string;
          order?: "asc" | "desc";
          q?: string;
          [key: string]: string | undefined;
        };
      };
      output: {
        success: true;
        data: Array<TSelect & { allowedActions?: string[] }>;
        meta: PaginationMeta;
      };
      outputFormat: "json";
      status: 200;
    };
    $post: {
      input: {
        json: TInsert;
        header?: {
          "Idempotency-Key"?: string;
          [key: string]: string | undefined;
        };
      };
      output: {
        success: true;
        data: TSelect;
      };
      outputFormat: "json";
      status: 201;
    };
  };
  "/:id": {
    $get: {
      input: {
        param: { id: string };
      };
      output: {
        success: true;
        data: TSelect & { allowedActions?: string[] };
      };
      outputFormat: "json";
      status: 200;
    };
    $patch: {
      input: {
        param: { id: string };
        json: Partial<TInsert>;
        header?: {
          "Idempotency-Key"?: string;
          [key: string]: string | undefined;
        };
      };
      output: {
        success: true;
        data: TSelect;
      };
      outputFormat: "json";
      status: 200;
    };
    $put: {
      input: {
        param: { id: string };
        json: Partial<TInsert>;
      };
      output: {
        success: true;
        data: TSelect;
      };
      outputFormat: "json";
      status: 200;
    };
    $delete: {
      input: {
        param: { id: string };
        header?: {
          "Idempotency-Key"?: string;
          [key: string]: string | undefined;
        };
      };
      output: {
        success: true;
      };
      outputFormat: "json";
      status: 200;
    };
  };
  "/aggregate": {
    $get: {
      input: {
        query?: {
          metrics?: string;
          groupBy?: string;
          dateInterval?: "day" | "week" | "month" | "year" | string;
          dateColumn?: string;
          [key: string]: string | undefined;
        };
      };
      output: {
        success: true;
        data: Record<string, unknown>[];
      };
      outputFormat: "json";
      status: 200;
    };
  };
  "/batch-update": {
    $patch: {
      input: {
        json:
          | { ids: Array<string | number>; data: Partial<TInsert> }
          | { items: Array<{ id: string | number; data: Partial<TInsert> }> };
        header?: {
          "Idempotency-Key"?: string;
          [key: string]: string | undefined;
        };
      };
      output: {
        success: true;
        data: TSelect[];
      };
      outputFormat: "json";
      status: 200;
    };
  };
  "/batch-delete": {
    $post: {
      input: {
        json: { ids: Array<string | number> };
        header?: {
          "Idempotency-Key"?: string;
          [key: string]: string | undefined;
        };
      };
      output: {
        success: true;
      };
      outputFormat: "json";
      status: 200;
    };
  };
  "/:id/transition": {
    $post: {
      input: {
        param: { id: string };
        json: { action: string; reason?: string; expectedState?: string; expectedVersion?: string | number };
        header?: {
          "Idempotency-Key"?: string;
          [key: string]: string | undefined;
        };
      };
      output: {
        success: true;
        data: TSelect & { allowedActions?: string[] };
      };
      outputFormat: "json";
      status: 200;
    };
  };
  "/batch-create": {
    $post: {
      input: {
        json: { items: TInsert[] };
        header?: {
          "Idempotency-Key"?: string;
          [key: string]: string | undefined;
        };
      };
      output: {
        success: true;
        created: number;
        data: TSelect[];
      };
      outputFormat: "json";
      status: 201;
    };
  };
  "/batch-transition": {
    $post: {
      input: {
        json: { ids: Array<string | number>; action: string; reason?: string };
        header?: {
          "Idempotency-Key"?: string;
          [key: string]: string | undefined;
        };
      };
      output: {
        success: true;
        transitioned: number;
        data: TSelect[];
      };
      outputFormat: "json";
      status: 200;
    };
  };
  "/import": {
    $post: {
      input: {
        json: { rows: Array<Record<string, unknown>>; dryRun?: boolean; mode?: ImportMode };
        header?: {
          "Idempotency-Key"?: string;
          [key: string]: string | undefined;
        };
      };
      output: { success: true; results: ImportReport };
      outputFormat: "json";
      status: 200;
    };
  };
  "/:id/restore": {
    $post: {
      input: {
        param: { id: string };
        header?: {
          "Idempotency-Key"?: string;
          [key: string]: string | undefined;
        };
      };
      output: {
        success: true;
        data: TSelect;
      };
      outputFormat: "json";
      status: 200;
    };
  };
  "/sync-downstream": {
    $post: {
      input: {
        json: {
          targetTenantIds: Array<string | number>;
          recordIds?: Array<string | number>;
          strategy?: "overwrite" | "skip" | "clone";
          matchField?: string;
        };
        header?: {
          "Idempotency-Key"?: string;
          [key: string]: string | undefined;
        };
      };
      output: {
        success: true;
        total: number;
        created: number;
        updated: number;
        skipped: number;
        targetTenantIds: Array<string | number>;
      };
      outputFormat: "json";
      status: 200;
    };
  };
};

export type ResourceApp<
  Env extends Record<string, unknown> = Record<string, unknown>,
  TSelect = any,
  TInsert = any
> = Hono<{ Bindings: Env }, ResourceSchema<TSelect, TInsert>, "/">;

type UnionToIntersection<U> = (U extends any ? (k: U) => void : never) extends (k: infer I) => void ? I : never;

export type ApiSchemaFromResources<TResources extends Record<string, Hono<any, any, any>>> =
  [
    UnionToIntersection<
      {
        [K in keyof TResources & string]: TResources[K] extends Hono<any, infer S, any>
          ? MergeSchemaPath<S, `/${K}`>
          : never;
      }[keyof TResources & string]
    >
  ] extends [infer Merged extends Schema]
    ? Merged
    : Schema;

export type ExtractVersion<V> = V extends string
  ? V
  : V extends { version: infer Version extends string }
  ? Version
  : undefined;

export type ApiApp<
  Env extends Record<string, unknown>,
  TResources extends Record<string, Hono<any, any, any>>,
  TVersion extends string | undefined = undefined
> = TVersion extends string
  ? Hono<{ Bindings: Env }, MergeSchemaPath<ApiSchemaFromResources<TResources>, `/${TVersion}`>, "/">
  : Hono<{ Bindings: Env }, ApiSchemaFromResources<TResources>, "/">;


export interface ResourcePaginationConfig {
  type?: "offset" | "cursor" | "both";
  defaultLimit?: number;
  maxLimit?: number;
  cursorColumn?: string;
  /**
   * Whether list responses run the COUNT query behind `meta.total` /
   * `meta.totalPages`. Default `"always"`. `"never"` skips the count on
   * every list request (clients cannot re-enable it): meta omits
   * `total`/`totalPages` and `hasNext` is proved by fetching one extra
   * row. Per request, `?total=false` opts out the same way on an
   * `"always"` resource. For relevance-ranked search, `meta.total` is
   * the full match count and is not capped by
   * `search.virtualTable.maxCandidates`, so it can exceed the reachable
   * ranked window when a cap is set.
   */
  total?: "always" | "never";
}

export interface ResourceAggregateConfig {
  enabled?: boolean;
  defaultMetrics?: string[];
  allowedMetrics?: string[];
  allowedFields?: string[];
  allowedGroupBy?: string[];
  dateColumn?: string;
  maxLimit?: number;
}

export type MethodRoles = Partial<Record<ResourceMethodName, string[]>>;

/**
 * Import configuration does NOT live on the resource. Declare it with
 * `defineImport` from `@honocube/import` and pass it to
 * `createImportPlugin({ imports: [...] })` — the resource stays data
 * and rules, the import descriptor owns the file shape.
 */

export interface NamingSeriesConfig<AppContext = any, _TRecord = any> {
  /**
   * The column name where the generated sequence is saved.
   * e.g. "code", "invoiceNumber", "orderNumber"
   */
  field: string;

  /**
   * Pattern template or dynamic pattern selector function.
   * Examples:
   * - "INV-{YYYY}-{#####}" -> "INV-2026-00001"
   * - "PO-{YY}-{MM}-{####}" -> "PO-26-11-0001"
   * - "DOC-{#####}" -> "DOC-00001"
   * - (ctx, data) => data.isExport ? "EXP-{YYYY}-{#####}" : "INV-{YYYY}-{#####}"
   */
  pattern: string | ((appContext: AppContext, data: any) => string | Promise<string>);

  /**
   * Whether to allow the client to manually supply a value.
   * - `false` (default): Any client-provided value is overridden with the generated sequence.
   * - `true`: Generates sequence only if the client omitted the field.
   */
  allowManual?: boolean;

  /**
   * Optional custom sequence provider or counter store.
   * If omitted, Honocube allocates from the atomic counter table
   * (`naming_counters`, see schema factories) — that table must
   * exist or allocation fails loudly. There is no silent fallback.
   */
  counter?: NamingSeriesCounter;
  /** Counter table name override. Default "naming_counters". */
  counterTable?: string;
  /**
   * Explicit legacy opt-in: derive the next number by scanning existing
   * codes (LIKE prefix, numeric max including trashed rows) instead of
   * the atomic counter table. NOT safe under concurrency — duplicates
   * are possible — and logs a warning. Migration aid only.
   */
  legacyScan?: boolean;
  /**
   * IANA timezone for date tokens ({YYYY}/{MM}/{DD}). Resolution order:
   * this, tenancy timezone, appContext tenantTimezone/timezone, UTC.
   */
  timezone?: string;
}

export interface WorkflowStateConfig {
  /**
   * Whether all fields can be edited in this state.
   * If true, regular updates are permitted.
   * If false or omitted, only fields in `allowFields` can be updated.
   */
  editable?: boolean;

  /**
   * Whitelist of fields permitted to be modified in this state.
   * If empty and editable is not true, document is locked against field modifications.
   */
  allowFields?: string[];

  /**
   * Roles authorized to perform updates when the document is in this state.
   */
  roles?: string[];
}

export interface WorkflowParentLockConfig<TTable = unknown> {
  /**
   * Parent database table.
   */
  table: TTable;

  /**
   * Foreign key column on the child table pointing to the parent document.
   */
  foreignKey: string;

  /**
   * Primary or unique reference key column on the parent table.
   * Defaults to "id".
   */
  referenceKey?: string;

  /**
   * Column storing the workflow status on the parent table.
   * Defaults to "status".
   */
  field?: string;

  /**
   * Initial status on the parent table if undefined.
   * Defaults to "draft".
   */
  initial?: string;

  /**
   * States of the parent document where child modifications and deletions are permitted.
   * Defaults to ["draft"].
   */
  editableStates?: string[];
}

export interface WorkflowRelationLockConfig {
  /**
   * Name of the relation (from relations.many) to lock.
   */
  relation: string;

  /**
   * Parent states in which the child records are allowed to be modified or deleted.
   * Defaults to the parent workflow's editableStates.
   */
  editableStates?: string[];
}

export interface WorkflowCascadeConfig<AppContext = any, TRecord = any> {
  /**
   * Name of the relation (from relations.many) to cascade updates to.
   */
  relation: string;

  /**
   * Fields to update on the related child records.
   * Can be an object or a function returning fields.
   */
  set:
    | Record<string, unknown>
    | ((appContext: AppContext, record: TRecord) => Record<string, unknown> | Promise<Record<string, unknown>>);
}

export interface WorkflowChildRequirement<AppContext = any, TRecord = any> {
  /**
   * Name of the relation (from relations.many) to validate.
   */
  relation: string;

  /**
   * Minimum count of child records required for the transition.
   */
  minCount?: number;

  /**
   * Maximum count of child records allowed for the transition.
   */
  maxCount?: number;

  /**
   * Field criteria that every child record must match (e.g. { status: "ready" }).
   */
  match?: Record<string, unknown>;

  /**
   * Custom validator callback for child records.
   */
  validate?: (children: any[], appContext: AppContext, parentRecord: TRecord) => boolean | string | Promise<boolean | string>;
}

export interface WorkflowTransition<AppContext = any, TRecord = any> {
  /**
   * Source state(s) allowed for this transition.
   * Can be a single state string, an array of states, or "*" for any state.
   */
  from: string | string[];

  /**
   * Target state for this transition.
   */
  to: string;

  /**
   * Optional action name/identifier for the transition (e.g. "submit", "approve", "reject").
   */
  action?: string;

  /**
   * Roles authorized to execute this transition.
   */
  roles?: string[];

  /**
   * Permission name evaluated via auth.can.
   */
  permission?: string;

  /**
   * Dynamic business rule callback (e.g. preventing self-approval).
   */
  guard?: (appContext: AppContext, record: TRecord) => boolean | Promise<boolean>;

  /**
   * Fields automatically assigned on transition.
   * Can be an object or a function returning fields.
   * e.g. (ctx) => ({ approvedBy: ctx.userId, approvedAt: new Date().toISOString() })
   */
  fields?: Record<string, any> | ((appContext: AppContext, record: TRecord) => Record<string, any> | Promise<Record<string, any>>);

  /**
   * Declarative child record validations before executing this transition.
   */
  requireChildren?: WorkflowChildRequirement<AppContext, TRecord>[];

  /**
   * Declarative cascades to update related child records upon transition.
   */
  cascade?: WorkflowCascadeConfig<AppContext, TRecord>[];

  /**
   * When true, executing this action requires a non-empty `reason`
   * (recorded in audit/outbox workflow metadata).
   */
  requireReason?: boolean;
}

/** A named workflow action: the record key in `workflow.actions` is the action name. */
export type WorkflowActionConfig<AppContext = any, TRecord = any> =
  Omit<WorkflowTransition<AppContext, TRecord>, "action">;

export interface WorkflowConfig<AppContext = any, TRecord = any> {
  /**
   * Column storing the document state.
   * Defaults to "status".
   */
  field?: string;

  /**
   * Initial state assigned when a record is created.
   * Defaults to "draft".
   */
  initial?: string;

  /**
   * States where all regular field updates and deletes are permitted.
   * Defaults to [initial] (e.g. ["draft"]).
   */
  editableStates?: string[];

  /**
   * Fine-grained per-state field editing rules.
   */
  states?: Record<string, WorkflowStateConfig>;

  /**
   * Allowed state transitions (legacy array shape). An unnamed transition
   * is addressable by its target state name on the transition endpoint.
   */
  transitions?: WorkflowTransition<AppContext, TRecord>[];

  /**
   * Named workflow actions (preferred shape): the key is the action name
   * clients send to `POST /:id/transition`, so `approve` and
   * `force-approve` can target the same state with different roles/guards.
   */
  actions?: Record<string, WorkflowActionConfig<AppContext, TRecord>>;

  /**
   * Relations that inherit the parent document's lock status.
   * When the parent document is in a non-editable state, child records belonging
   * to this parent cannot be modified or deleted.
   */
  lockRelations?: Array<string | WorkflowRelationLockConfig>;

  /**
   * Direct parent lock configuration for child resources.
   * Locks this resource against updates and deletions when the referenced parent document is in a non-editable state.
   */
  parentLock?: WorkflowParentLockConfig;

  /**
   * Optional lifecycle hooks.
   */
  hooks?: {
    beforeTransition?: (
      transition: { from: string; to: string; action?: string; reason?: string },
      record: TRecord,
      c: Context,
      tx: any,
      appContext: AppContext
    ) => Promise<boolean | void | Record<string, any>>;

    /**
     * Post-commit notification hook: runs AFTER the transition write
     * has committed (before audit/event post-commit effects). It is
     * NOT transactional — rows written here do not roll back with the
     * transition, and a throw here cannot undo it. For atomic posting
     * use `transactionalAfterTransition`.
     */
    afterTransition?: (
      transition: { from: string; to: string; action?: string; reason?: string },
      record: TRecord,
      c: Context,
      tx: any,
      appContext: AppContext
    ) => Promise<void>;

    /**
     * Transactional posting seam: runs INSIDE the real interactive
     * transaction that writes the transition, after the status/version
     * update, relation sync, cascade and outbox persistence, and
     * before commit. `record` is the written record; `tx` is the
     * transaction adapter — read current children and write posting
     * rows through it, never through the outer adapter. Throwing
     * rolls back everything: status/version, relations/cascade,
     * posting rows written via `tx`, and the outbox entry persisted
     * in the same transaction (a sink writing outside `tx` is outside
     * rollback, as with any external side effect); no
     * audit/event/`afterTransition`
     * post-commit effect fires. In batch-transition every unit and
     * its hook share one transaction — one hook failure rolls back
     * the whole batch. Never called for a dry run.
     *
     * Interactive-transaction drivers ONLY. On batch-only drivers
     * (Cloudflare D1, neon-http, sqlite-proxy) and synchronous
     * drivers (better-sqlite3, bun-sqlite, sql-js) there is no
     * interactive async transaction to post inside, so a transition
     * on a resource with this hook configured is refused BEFORE
     * prepare — before any hook runs or naming number is consumed —
     * with `500 TRANSACTIONAL_TRANSITION_UNSUPPORTED`. Honocube does
     * not pretend transactional posting works on D1: the write-guard
     * table makes the CAS atomic there but cannot run imperative
     * posting logic between statements. A statement-enlistment
     * variant (hook returns statements for the driver batch) is a
     * design discussion, not built. Use a driver with interactive
     * transactions (libSQL, PostgreSQL, MySQL) for posting resources.
     * Non-transition writes (create/update/delete/import) on the
     * same resource are unaffected and keep their normal routing.
     */
    transactionalAfterTransition?: (
      transition: { from: string; to: string; action?: string; reason?: string },
      record: TRecord,
      c: Context,
      tx: any,
      appContext: AppContext
    ) => Promise<void>;
  };
}


export interface AuditConfig<AppContext = any, TRecord = any> {
  /**
   * Whether auditing is enabled for this resource. Defaults to true if audit config is defined.
   */
  enabled?: boolean;

  /**
   * Actions to audit. Defaults to all actions ("create", "update", "delete", "batch-update", "batch-delete", "transition").
   */
  actions?: AuditAction[];

  /**
   * Fields to exclude entirely from diffs and snapshots (e.g. "password", "token").
   */
  excludeFields?: string[];

  /**
   * Fields whose values should be masked in diffs (e.g. "creditCard").
   */
  maskFields?: string[];

  /**
   * Mask replacement string. Defaults to "********".
   */
  maskString?: string;

  /**
   * Whether to include full oldData and newData snapshots in the audit entry.
   * Defaults to false (diff-only).
   */
  includeSnapshots?: boolean;

  /**
   * Custom metadata callback to enrich the audit entry.
   */
  metadata?: (
    c: Context,
    appContext: AppContext,
    record?: TRecord
  ) => Record<string, unknown> | Promise<Record<string, unknown>>;
}

export interface AppAuditConfig<
  Env extends Record<string, unknown> = Record<string, unknown>,
  AppContext = any
> {
  /**
   * Resolves the actor identifier from the application context.
   * Defaults to checking appContext.userId ?? appContext.user?.id ?? appContext.actorId.
   */
  getActorId?: (
    appContext: AppContext,
    c: Context<{ Bindings: Env }>
  ) => string | number | null | undefined | Promise<string | number | null | undefined>;

  /**
   * Global fields to exclude from audit diffs across all resources.
   */
  excludeFields?: string[];

  /**
   * Global fields to mask in audit diffs across all resources.
   */
  maskFields?: string[];

  /**
   * Mask replacement string. Defaults to "********".
   */
  maskString?: string;

  /**
   * Execution mode: "async" (non-blocking via c.executionCtx.waitUntil or background promise)
   * or "sync" (awaited before sending HTTP response).
   * Defaults to "async".
   */
  mode?: "async" | "sync";

  /**
   * Guards the /audit-logs admin routes. When configured, every admin route
   * runs this hook and answers 403 when it returns false.
   */
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
}


export interface ResourceOutboxConfig {
  /**
   * Whether outbox recording is enabled for this resource. Defaults to true if outbox config is defined.
   */
  enabled?: boolean;

  /**
   * Actions / events to record in the outbox. Defaults to all mutation events ("create", "update", "delete", "batch-update", "batch-delete", "transition").
   */
  events?: OutboxEvent[];
}

export interface AppOutboxConfig<
  Env extends Record<string, unknown> = Record<string, unknown>,
  AppContext = any
> {
  /**
   * Custom transactional sink / handler to persist or handle outbox records.
   * Invoked within the active transaction adapter. (RFC 0002 §3.4 — the
   * kernel ships no outbox table; persistence lives in @honocube/webhooks.)
   */
  sink?: ((
    record: OutboxRecord,
    tx: DatabaseAdapter<any, any, any>,
    c: Context<{ Bindings: Env }>,
    appContext: AppContext,
    enlistment?: OutboxEnlistment
  ) => Promise<void> | void) & {
    /**
     * Declare that this sink enlists its insert in the write batch via
     * the enlistment context. Non-enlisting sinks are deferred to
     * after-commit in batch mode so a failed batch leaves no orphan
     * outbox row (or refused under atomicity.strictOutboxEnlistment).
     */
    enlists?: boolean;
  };

  /**
   * Whether outbox recording is enabled by default for all resources when an
   * outbox sink or plugin is configured. Defaults to true.
   */
  enabledByDefault?: boolean;
}

export type {
  VerifyWebhookSignatureOptions,
  VerifyWebhookSignatureResult,
} from "@honocube/contracts";

export interface AppConfig<Env extends Record<string, unknown> = Record<string, unknown>, AppContext = any> {
  adapter: DatabaseAdapter<any, any, any> | ((c: Context<{ Bindings: Env }>) => DatabaseAdapter<any, any, any>);
  strategy?: DatabaseStrategy; // "batch" | "transaction" | "none"
  /**
   * Declared deployment shape (P0.6). Never sniffed. Undeclared is
   * warn-only; "node-single" makes in-memory defaults correct and
   * silent; "node-multi"/"workers" make *implicit* in-memory defaults
   * (rate-limit, idempotency, event bus, plugin stores) throw at
   * startup, and `strategy: "none"` throw unless explicitly allowed.
   * Explicitly passed memory stores remain allowed with a warning.
   */
  runtime?: RuntimeKind;
  /**
   * Process-local state policy (P0.6): `memoryStores: "allow"` is the
   * explicit opt-out of the fail-fast defaults, `"warn"` downgrades
   * throws to warnings, `"throw"` refuses any memory store.
   */
  state?: RuntimeStateConfig;
  middleware?: MiddlewareHandler<{ Bindings: Env }>[];
  schema?: Record<string, unknown>; // Global schema for convenience
  logger?: AppLogger; // Global framework logger
  observability?: ObservabilityConfig; // Opt-in request timing/metrics hooks
  cache?: AppCache; // Global cache provider
  rateLimiter?: RateLimiter | RateLimitStore; // Global rate limiter
  rateLimit?: RateLimitConfig<Env, AppContext>; // Global rate limit config
  storage?: AppStorage; // Global storage provider
  mediaBaseUrl?: string; // e.g., 'https://cdn.example.com/'
  onEvent?: (event: ResourceEvent<AppContext>) => Promise<void> | void;
  /**
   * Resolves the caller's appContext. Called ONCE per request: the
   * result is the request-start capability snapshot shared by every
   * surface (handlers, realtime, actions, import, idempotency), and
   * role/permission checks memoise against that object's identity.
   * Mutating capabilities mid-request therefore does not take effect
   * until the next request; SSE re-authorization deliberately takes a
   * fresh snapshot so revocation lands on live streams. A rejection is
   * not cached — the next surface to ask retries.
   */
  getContext?: (c: Context<{ Bindings: Env }>) => Promise<AppContext> | AppContext;
  tenancy?: TenancyConfig<Env, AppContext>;
  /**
   * Trust forwarded IP headers for rate limiting / audit IPs when
   * tenancy is not configured. Default false; see
   * `TenancyConfig.trustProxy`.
   */
  trustProxy?: boolean;
  /**
   * Auth port surface (RFC 0002 P3): the kernel resolves actors and
   * permissions through these hooks — Better Auth or any adapter fills
   * them. Honocube ships no auth of its own (no sessions, passwords, 2FA,
   * or impersonation).
   */
  auth?: {
    /** Resolve the caller from the request (AuthPort.resolve). */
    resolve?: (
      c: Context<{ Bindings: Env }>
    ) => Promise<{ id: string | number; roles?: string[]; tenantId?: string | number | null; [key: string]: unknown } | null> | { id: string | number; roles?: string[]; tenantId?: string | number | null; [key: string]: unknown } | null;
    /**
     * Permission check. Record-independent calls (`record` undefined)
     * are memoised per request-start appContext + permission; calls
     * with a record always evaluate. Rejections are not cached.
     */
    can?: (appContext: AppContext, permission: string, record?: any) => boolean | Promise<boolean>;
    /**
     * Role resolution, memoised per request-start appContext: one call
     * per request however many rows/fields check roles. Rejections are
     * not cached.
     */
    getRole?: (appContext: AppContext) => string | string[] | null | undefined | Promise<string | string[] | null | undefined>;
  };
  namingSeries?: {
    counter?: NamingSeriesCounter;
    counterTable?: string;
    legacyScan?: boolean;
    timezone?: string;
  };
  /** Atomicity truth configuration (P0.2): write guard, outbox enlistment. */
  atomicity?: AtomicityConfig;
  idempotency?: IdempotencyConfig;
  audit?: AppAuditConfig<Env, AppContext>;
  outbox?: AppOutboxConfig<Env, AppContext>;
  realtime?: boolean | {
    enabled?: boolean;
    keepAliveIntervalMs?: number;
    /** Max concurrent SSE subscribers on the bus. Default 1000. */
    maxSubscribers?: number;
    /** Max events buffered per slow SSE consumer before it is dropped. Default 100. */
    maxBufferedEvents?: number;
    /** How often live SSE streams re-run authorization. Default 5 minutes; 0 disables. */
    reauthIntervalMs?: number;
  };
  eventBus?: EventBus;
  /**
   * Optional plugin packages (audit, webhooks, …) — the kernel mounts their
   * routes and fans mutation events out to their sinks. (RFC 0003 Phase 3.)
   */
  plugins?: Plugin[];
  /**
   * Optional prefix for Honocube-owned system tables (kernel defaults
   * such as `naming_counters` / `write_guards`). Default: NO prefix —
   * no brand is forced into the developer's database. Set e.g.
   * `"app_"` to group system tables; pass the same prefix to plugin
   * `declare*Table({ tablePrefix })` factories and stores so package
   * tables match. Explicit table names/objects are never renamed
   * unless a prefix is also given there.
   */
  tablePrefix?: string;
}



export interface ResourceVirtualTableConfig {
  /** Name of the FTS5 virtual table (e.g., 'posts_fts') */
  tableName: string;

  /**
   * How the virtual table is kept in sync with the source table:
   * - "hooks": Managed automatically by @honocube/api afterCreate/afterUpdate/afterDelete hooks
   * - "triggers": Managed externally by database triggers in migrations
   */
  sync?: "hooks" | "triggers";

  /** Enable BM25 relevance ranking (default: true) */
  ranking?: boolean;

  /** Column weights for BM25 ranking (e.g., { title: 5.0, content: 1.0 }) */
  weights?: Record<string, number>;

  /** Tokenizer to use (e.g., 'porter unicode61', 'unicode61') */
  tokenizer?: string;

  /**
   * Optional cap on how many ranked local candidates relevance search
   * will consider, bounding CPU for very common terms on huge tables.
   * No default cap. When set, local matches ranked beyond the cap are
   * unreachable by paging (relation-only matches still append after the
   * capped local window); the reported total count is unchanged, so it
   * can exceed the number of reachable local rows. Must be a positive
   * integer.
   */
  maxCandidates?: number;
}

export interface ResourceTsvectorConfig {
  /** Column containing the tsvector (default: 'search_vector' or dynamically generated) */
  column?: string;
  /** Language configuration for to_tsquery / websearch_to_tsquery (default: 'english') */
  language?: string;
  /** Ranking function: 'ts_rank' | 'ts_rank_cd' (default: 'ts_rank') */
  rankingFunction?: "ts_rank" | "ts_rank_cd";
}

export interface ResourceFulltextConfig {
  /**
   * Declares that a MySQL FULLTEXT index exists over `search.fields`
   * (the MATCH column list must match the index exactly). Presence of
   * this config is what lets `strategy: "auto"` select fulltext on
   * MySQL; without it auto falls back to LIKE rather than guessing an
   * index exists.
   */
  index?: string;
}

export interface ResourceSearchConfig<TSelect = any> {
  /** Fields on the main table to include in search */
  fields?: (keyof TSelect | string)[];

  /** Related tables / child records to search across */
  relations?: string[];

  /**
   * Search strategy:
   * - "auto": dialect full-text when its backing structure is declared
   *   (sqlite virtualTable -> fts5, pg tsvector -> tsvector, mysql
   *   fulltext config -> fulltext), otherwise LIKE
   * - "fts5": SQLite/D1 FTS5 virtual table (sqlite only)
   * - "tsvector": PostgreSQL tsvector (postgresql only)
   * - "fulltext": MySQL MATCH ... AGAINST boolean mode (mysql only)
   * - "like": substring matching (ILIKE on PostgreSQL)
   * An explicit strategy on the wrong dialect refuses loudly at
   * startup/first use; it never silently degrades to LIKE.
   */
  strategy?: "auto" | "fts5" | "tsvector" | "fulltext" | "like";

  /**
   * FTS5 / Virtual Table configuration (for Cloudflare D1 & SQLite)
   */
  virtualTable?: ResourceVirtualTableConfig;

  /**
   * PostgreSQL tsvector configuration
   */
  tsvector?: ResourceTsvectorConfig;

  /**
   * MySQL FULLTEXT declaration (see ResourceFulltextConfig). Required
   * for `strategy: "auto"` to select fulltext on MySQL.
   */
  fulltext?: ResourceFulltextConfig | true;
}

/**
 * One declarative uniqueness rule, enforced by the write pipeline on
 * create/update/batch/import (and restore): a string is a single
 * field, an array is a composite, the object form adds options.
 * Checks are tenant-scoped when tenancy is active, ignore
 * soft-deleted rows, exclude the row being updated, catch duplicates
 * inside one batch, and skip rows where any field is null (SQL
 * unique semantics). This is a check-then-write guard for a clean
 * 409 UNIQUE_CONFLICT — keep a database unique index as the race
 * backstop; its violation is also mapped to 409.
 */
export type UniqueRule =
  | string
  | string[]
  | {
      fields: string[];
      /** Compare string values case-insensitively (emails, slugs). */
      ignoreCase?: boolean;
      /**
       * Scope the check to the caller's tenant (default true when
       * tenancy is active and the table has the tenant column).
       * `false` makes the value unique across all tenants.
       */
      tenant?: boolean;
    };

/**
 * One declarative foreign-key existence rule: `references: {
 * customerId: customers }` or the object form. The pipeline rejects
 * a create/update/batch/import whose non-null value names no live
 * row (422 REFERENCE_NOT_FOUND), tenant-scoped when the target table
 * has the tenant column unless `tenancy: false` (global lookup
 * tables). `key` defaults to "id"; `softDelete` names the target's
 * soft-delete stamp so trashed targets do not count as existing.
 * Updates that do not touch the field are not re-checked.
 */
export type ReferenceRule =
  | unknown
  | {
      table: unknown;
      key?: string;
      softDelete?: string;
      tenancy?: false;
    };

export interface ResourceConfig<
  TTable = unknown,
  TSelect = InferSelect<TTable>,
  TInsert = InferInsert<TTable>,
  Env extends Record<string, unknown> = Record<string, unknown>,
  AppContext = any
> {
  name: string;
  queryKey?: string;
  table: TTable;
  schema?: Record<string, unknown>; // Scoped schema for performance
  adapter?: DatabaseAdapter<TTable, TSelect, TInsert> | ((c: Context<{ Bindings: Env }>) => DatabaseAdapter<TTable, TSelect, TInsert>);
  validator:
    | StandardSchemaV1<unknown, TInsert>
    | [StandardSchemaV1<unknown, TInsert>, StandardSchemaV1<unknown, any>]
    | { create: StandardSchemaV1<unknown, TInsert>; update: StandardSchemaV1<unknown, any> };
  
  // Resource options
  middleware?: MiddlewareHandler<{ Bindings: Env }>[];
  methods?: ResourceMethodName[];
  /**
   * Maximum records per batch request (batch-create/update/delete/
   * transition). Defaults to 100; larger requests answer 400
   * BATCH_TOO_LARGE so clients chunk deliberately.
   */
  maxBatchSize?: number;
  softDelete?: string;
  /**
   * Declarative uniqueness, enforced on every write surface (see
   * UniqueRule). Replaces the old restore-only `uniqueFields`.
   * `unique: ["sku", ["tenantId", "code"], { fields: ["email"], ignoreCase: true }]`
   */
  unique?: UniqueRule[];
  /**
   * Declarative foreign-key existence (see ReferenceRule):
   * `references: { customerId: customers, warehouseId: { table: warehouses, softDelete: "deletedAt" } }`
   */
  references?: Record<string, ReferenceRule>;
  slugs?: string[];
  tenancy?: boolean | ResourceTenancyConfig;
  roles?: string[] | MethodRoles;
  fields?: Record<string, FieldRule<AppContext, TSelect>>;
  fieldViolationStrategy?: FieldViolationStrategy;
  /**
   * Opt FLAC-restricted fields back into system payloads (outbox/webhook
   * deliveries, audit diffs/snapshots). By default those payloads strip
   * or mask every field whose read rule is not literally `true`, because
   * the system audience has no roles. `true` includes all restricted
   * fields; a string array includes only the named ones. `hidden` fields
   * are always stripped and cannot be opted in.
   */
  includeRestrictedFields?: boolean | string[];
  /**
   * Per-resource metadata (typed field definitions + per-record
   * values, `@honocube/metadata`). Default off. `true` requires the
   * metadata plugin with an explicit value store for this resource
   * (its own `<resource>_metadatas` table, developer-migrated via
   * the gist) — assembly fails loudly without it, and a store for a
   * resource without `metadata: true` fails assembly too (the config
   * is authoritative both ways); there is no implicit in-memory
   * store. A `metadata` object in a create/update payload is
   * validated and persisted through that store in the same
   * transaction/driver batch as the record (create replaces, update
   * merges, `null` removes) — no second call. Values are
   * tenant-scoped and are not core reporting data.
   */
  metadata?: boolean;
  namingSeries?: NamingSeriesConfig<AppContext, TSelect>;
  workflow?: WorkflowConfig<AppContext, TSelect>;
  audit?: boolean | AuditConfig<AppContext, TSelect>;
  outbox?: boolean | ResourceOutboxConfig;
  computed?: Record<string, ComputedFieldDefinition<TSelect, AppContext>>;
  virtualFields?: Record<string, ComputedFieldDefinition<TSelect, AppContext>>;
  aggregate?: boolean | ResourceAggregateConfig; 
  
  realtime?: boolean | {
    enabled?: boolean;
    channel?: string;
    /** Max concurrent SSE subscribers (overrides the global cap). */
    maxSubscribers?: number;
    /** Max events buffered per slow SSE consumer before it is dropped. */
    maxBufferedEvents?: number;
    /** How often live SSE streams re-run authorization; 0 disables. */
    reauthIntervalMs?: number;
  };
  
  // Security
  /**
   * Explicitly allow unauthenticated access to this resource.
   * Fail-closed default: a resource with no `roles`, `permissions`, or
   * `authorize` policy denies every operation unless `public: true` is set.
   * Configured roles/permissions/authorize are still enforced when present.
   */
  public?: boolean;
  permissions?: Partial<Record<ResourceMethodName, string>>;
  authorize?: (appContext: AppContext, action: ResourceMethodName, record?: TSelect) => boolean | Promise<boolean>;

  // UI/API Hints
  /**
   * Server-only fields: never returned by any read, spec, search,
   * filter, audit or outbox payload, and never accepted from the
   * client (stripped from payloads). A before-hook (trusted server
   * code) MAY set them — that is how a NOT NULL secret column
   * (`keyHash`, cart `token`) is server-generated on create.
   */
  hidden?: (keyof TSelect)[];
  /**
   * Write-only fields: the client may send them (subject to field
   * write rules and the validator — a required password works), a
   * before-hook may transform them (hashing), but they are never
   * returned, searched, filtered, or carried in spec/audit/outbox
   * payloads. The write schema in the OpenAPI spec includes them;
   * the read schema does not.
   */
  writeOnly?: (keyof TSelect)[];

  // Data Transformation
  transform?: (record: TSelect, appContext: AppContext) => unknown | Promise<unknown>;
  
  // Performance & Protection
  cache?: {
    enabled: boolean;
    ttl?: number; // Time-to-live in seconds
    /**
     * Identifies the caller in the cache key.
     *
     * A cached response may only be shared between callers when the key
     * says who is asking. `scope` and `transform` both depend on the app
     * context, so two callers sending the same query can be owed different
     * rows — a key without a caller dimension hands the first caller's
     * response to the second one.
     *
     * The returned string becomes part of the cache key, so it has to
     * distinguish every caller that must not see another caller's data.
     * Returning `undefined` — an anonymous caller, for instance — leaves
     * the response uncached.
     *
     * When this is not set at all the resource is served from the database
     * every time and nothing is read from or written to the cache. A
     * resource whose response is the same for everybody can say so
     * explicitly with `keyBy: () => 'shared'`.
     *
     * List/aggregate keys additionally carry a caller policy fingerprint
     * (roles, FLAC denials, permission outcomes), so a role change misses
     * entries cached under the old policy; `keyBy` must still capture
     * scope/transform dimensions. Detail/slug responses are never
     * response-cached.
     */
    keyBy?: (appContext: AppContext, query: Record<string, string>) => string | undefined;
  };
  
  rateLimit?: RateLimitConfig<Env, AppContext>;

  // Files
  uploads?: Record<string, { folder?: string }>;

  // Data Management
  timestamps?: boolean | {
    createdAt?: string; // Default: 'createdAt'
    updatedAt?: string; // Default: 'updatedAt'
  };
  
  versionControl?: boolean | {
    field?: string;
    strategy?: "optimistic";
  };

  // Mandatory Query Constraints
  scope?: (cols: any, ops: any, appContext: AppContext) => any;

  // New Search & Filter Configuration
  search?: ResourceSearchConfig<TSelect>;

  filter?: {
    allow?: (keyof TSelect | string)[];
  };

  defaultSort?: { field: string; direction: "asc" | "desc" } | { field: string; direction: "asc" | "desc" }[];
  pagination?: ResourcePaginationConfig;
  idempotency?: IdempotencyConfig;
  /** Per-resource atomicity override (merged over the app-level config). */
  atomicity?: AtomicityConfig;
  
  // Relations
  relations?: {
    one?: OneConfig<unknown>[];
    pivots?: PivotConfig<unknown>[];
    many?: ManyConfig<unknown>[];
  };

  with?: ResourceWithConfig; // Explicit control over which relations are returned

  hooks?: ResourceHooks<TSelect, TInsert, Env>;

  actions?: ActionConfig<Env, AppContext>[];
}

export interface ActionConfig<Env extends Record<string, unknown> = Record<string, unknown>, AppContext = any> {
  path: string;
  method: "get" | "post" | "put" | "patch" | "delete";
  /**
   * Explicitly allow unauthenticated access to this action. Otherwise the
   * action goes through the same access check as built-in methods: the
   * resource policy for the mapped operation (get→list, post→create,
   * put/patch→update, delete→delete), plus `roles`/`permission` below.
   */
  public?: boolean;
  /** Roles allowed to run this action (in addition to resource policy). */
  roles?: string[];
  /** Permission string required to run this action (via auth.can). */
  permission?: string;
  handler: (c: Context<{ Bindings: Env }>, appContext: AppContext, validatedData?: unknown) => Promise<unknown> | unknown;
  validator?: StandardSchemaV1<unknown, unknown>;
}

export interface OneConfig<TTable = unknown> {
  name: string; // the property name on the result
  table: TTable;
  foreignKey: string; // e.g., 'customerId' on the main table
  referenceKey: string; // e.g., 'id' on the related table
  search?: string[]; // searchable fields in this relation
  hidden?: string[]; // hidden fields in this relation
  writeOnly?: string[]; // write-only fields in this relation (never read)
  /**
   * Declare this relation global (no tenant column): related rows stay
   * visible under tenancy. Without it, a related row whose tenant value
   * is absent or outside the caller's readable tenants is not exposed.
   */
  tenancy?: false;
}

export interface PivotConfig<TTable = unknown> {
  name: string;
  table: TTable;
  targetTable?: unknown; // The actual table to search in
  foreignKey: string; // key on pivot linking to parent
  referenceKey: string; // key on pivot linking to target
  targetReferenceKey: string; // key on target table
  relationName: string;
  strategy?: "upsert" | "replace" | "append";
  lookupBy?: string | string[] | string[][];
  search?: string[]; // searchable fields in the target table
  hidden?: string[]; // hidden fields in the target table
  writeOnly?: string[]; // write-only fields in the target table
  /** Declare this relation global (no tenant column); see OneConfig.tenancy. */
  tenancy?: false;
}

export interface ManyConfig<TTable = unknown> {
  name: string;
  table: TTable;
  foreignKey: string; // key on child table linking back to parent
  referenceKey: string; // key on parent table
  schema: StandardSchemaV1<unknown, unknown>;
  strategy?: "upsert" | "replace" | "append";
  lookupBy?: string | string[] | string[][];
  search?: string[]; // searchable fields in this relation
  hidden?: string[]; // hidden fields in this relation
  writeOnly?: string[]; // write-only fields in this relation (never read)
  /**
   * Declare this relation global (no tenant column): related rows stay
   * visible under tenancy. Without it, a related row whose tenant value
   * is absent or outside the caller's readable tenants is not exposed.
   */
  tenancy?: false;
}

export type * from "./testing/types.js";
