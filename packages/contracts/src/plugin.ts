/**
 * The public plugin contract (epic #384 phase 7).
 *
 * Optional packages — first-party (@honocube/audit, @honocube/webhooks, …)
 * and third-party alike — implement `Plugin` and are passed to
 * `createApp({ plugins: [...] })`. The kernel owns no plugin state or schema;
 * plugins bring their own storage through ports.
 *
 * Trust model, stated plainly: plugins are in-process trusted code. There is
 * no sandbox. Declared capabilities exist for correctness and auditability,
 * not isolation — install only plugins you trust.
 *
 * This module has zero runtime dependencies, so the request/app surfaces are
 * structural types rather than Hono imports. A real Hono `Context`/`Hono`
 * instance satisfies them.
 */

import type { AuditEntry } from "./audit.js";
import type { OutboxRecord } from "./outbox.js";
import type { RealtimeEvent } from "./realtime.js";
import type { RuntimeKind, RuntimeStateConfig } from "./memory-store.js";
import type { ImportReport, ImportSheetConfig } from "./import.js";

/** The plugin API version this release of the kernel speaks. */
export const PLUGIN_API_VERSION = 1 as const;
export type PluginApiVersion = typeof PLUGIN_API_VERSION;

/**
 * Minimal structural view of the request context a plugin route handler
 * receives. The real object is a Hono `Context` with global middleware and
 * the resolved `appContext` already applied.
 */
export interface PluginRequestContext<AppContext = unknown> {
  req: {
    method: string;
    path: string;
    url: string;
    query(name: string): string | undefined;
    param(name: string): string | undefined;
    header(name: string): string | undefined;
    json(): Promise<unknown>;
    text(): Promise<string>;
  };
  get(key: "appContext"): AppContext | undefined;
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  json(body: unknown, status?: number): Response | Promise<Response>;
  text(body: string, status?: number): Response | Promise<Response>;
  html(body: string, status?: number): Response | Promise<Response>;
}

/** A plugin route handler. Returning a `Response` ends the request. */
export type PluginRouteHandler<AppContext = unknown> = (
  c: PluginRequestContext<AppContext>
) => Response | Promise<Response>;

/** Middleware shape used by the shared plugin route guard. */
export type PluginMiddleware<AppContext = unknown> = (
  c: PluginRequestContext<AppContext>,
  next: () => Promise<void>
) => Response | void | Promise<Response | void>;

/**
 * The guarded app surface a plugin mounts routes on. Every route registered
 * here runs the app's global middleware, context resolution, and the
 * plugin's declared authorization (fail-closed) before its handler.
 */
export interface PluginApp<AppContext = unknown> {
  get(path: string, ...handlers: PluginRouteHandler<AppContext>[]): unknown;
  post(path: string, ...handlers: PluginRouteHandler<AppContext>[]): unknown;
  put(path: string, ...handlers: PluginRouteHandler<AppContext>[]): unknown;
  patch(path: string, ...handlers: PluginRouteHandler<AppContext>[]): unknown;
  delete(path: string, ...handlers: PluginRouteHandler<AppContext>[]): unknown;
  all(path: string, ...handlers: PluginRouteHandler<AppContext>[]): unknown;
  use(path: string, ...handlers: PluginMiddleware<AppContext>[]): unknown;
}

/** Typed view of the app's realtime event bus, when enabled. */
export interface PluginEventBus {
  publish(event: RealtimeEvent): void;
  subscribe(
    filter: string | { resource?: string; tenantId?: string | number | null },
    handler: (event: RealtimeEvent) => void
  ): () => void;
}

/**
 * Public metadata about a registered resource. Deliberately names only —
 * backend internals (tables, columns, policy) are not exposed to plugins,
 * consistent with the no-`/meta` decision.
 */
/**
 * Result of a kernel record-authorization check for a plugin route
 * that acts on one composed resource record (e.g. metadata values).
 * `status` mirrors the resource route itself: 403 when record-
 * independent policy denies (same answer for missing ids), 404 when
 * the row is missing, out of scope, or row-level policy denies.
 */
export type PluginRecordAuthorization =
  | { allowed: true }
  | { allowed: false; status: 403 | 404 };

export interface PluginResourceInfo<AppContext = unknown> {
  /** Resource name as declared in `defineResource({ name })`. */
  name: string;
  /** Mount path key used in `defineApi({ <path>: resource })`. */
  path: string;
  /**
   * Kernel seam: authorize `action` on one record exactly as the
   * resource route would — record-independent policy first (403),
   * then scoped/tenanted row load and row-level policy (404).
   * Plugins acting on a composed record (metadata values) must call
   * this and fail closed on denial; absent only for resources the
   * kernel did not compose (routes/service-only mounting), where the
   * plugin's own `authorize` hook is the only gate.
   */
  authorizeRecord?: (
    c: PluginRequestContext<AppContext>,
    appContext: AppContext,
    action: "detail" | "update",
    recordId: string
  ) => Promise<PluginRecordAuthorization>;
  /**
   * The resource opted into per-resource metadata (`metadata: true`
   * on its config). The metadata plugin uses this to fail assembly
   * when no value store is registered for the resource; other
   * plugins may ignore it. No table/policy internals are exposed.
   */
  metadata?: boolean;
  /** Field names of the resource (names only), for template generation. */
  fields?: string[];
  /**
   * Kernel seam: import rows into this resource through the shared
   * write pipeline, using the sheet config from a `defineImport`
   * descriptor. The import plugin orchestrates sheets/transforms and
   * calls this per sheet — never HTTP self-calls. Authorization,
   * tenancy, FLAC, workflow, audit/outbox all run exactly as the
   * resource's own import route.
   */
  importRows?: (
    c: PluginRequestContext<AppContext>,
    sheet: ImportSheetConfig,
    rows: Record<string, unknown>[],
    options?: { dryRun?: boolean; mode?: string }
  ) => Promise<ImportReport>;
}

/**
 * Opaque handle to the mutation transaction a sink runs inside. Plugins may
 * pass it to their own store port; they cannot inspect kernel internals.
 */
export interface PluginTransaction {
  readonly __honocubePluginTransaction?: unique symbol;
}

/**
 * Outbox enlistment context (P0.2 / H23), passed as the 5th argument to
 * `outboxSink`. In batch mode the mutation runs as one driver batch with
 * no interactive transaction: an enlisting sink puts its insert in that
 * batch via `enlist`, so it commits/rolls back with the mutation. A
 * sink that cannot enlist (e.g. a memory store) must `defer` its write
 * to after-commit instead of persisting during batch assembly, which
 * would leave orphan rows for mutations that never happened.
 */
export interface OutboxEnlistmentContext {
  /** True when the write runs as a driver batch (no real transaction). */
  batch: boolean;
  /** Enlist a statement in the same atomic batch. */
  enlist(stmt: unknown): void;
  /** Run after this request's write commits; discarded on failure. */
  defer(task: () => void | Promise<void>): void;
}

/** Context handed to a plugin's `writeSink` for one written unit. */
export interface PluginWriteContext<AppContext = unknown> {
  resource: string;
  /** Unit kind: "create" or "update" (deletes/restores do not call it). */
  action: string;
  /** Originating surface: "single" | "batch" | "import" | "sync". */
  source?: string;
  /**
   * The written record's id. In driver-batch mode this may be a SQL
   * expression resolving to a just-inserted parent id (the same shape
   * relation statements receive), never a guessed value.
   */
  recordId: string | number | unknown;
  /** Tenant the write belongs to; `null` when none could be resolved. */
  tenantId?: string | null;
  /**
   * The resource opted into per-resource metadata (`metadata: true`).
   * Authoritative: a value store registered for a resource that did
   * not opt in does not enable metadata for it.
   */
  metadataEnabled: boolean;
  appContext?: AppContext;
}

/** Context supplied to a plugin once, at app assembly. */
export interface PluginContext<AppContext = unknown> {
  /** Guarded app the plugin mounts its routes on. */
  app: PluginApp<AppContext>;
  /** The app's realtime event bus, when enabled. */
  eventBus?: PluginEventBus;
  /** Read-only registry of composed resources (names/paths only). */
  resources: Readonly<Record<string, PluginResourceInfo>>;
  /**
   * Declared deployment shape from `createApp({ runtime })` (P0.6),
   * threaded so a plugin whose store defaulted to memory can fail
   * fast at registration under workers/node-multi instead of silently
   * splitting state per isolate/instance. Absent = undeclared
   * (warn-only); the kernel never sniffs the runtime.
   */
  runtime?: RuntimeKind;
  /** State policy from `createApp({ state })` (P0.6); see memory-store. */
  state?: RuntimeStateConfig;
  /**
   * Enqueue behavior to run after the given transaction commits. Used by
   * transactional plugin work (e.g. webhook delivery after outbox write).
   */
  afterCommit(
    tx: PluginTransaction,
    handler: () => void | Promise<void>
  ): void;
}

/** One route prefix a plugin declares ownership of. */
export interface PluginRouteCapability {
  /** Absolute path prefix, e.g. "/audit-logs". Collisions fail startup. */
  prefix: string;
}

/**
 * What a plugin declares it uses. Validated at startup: a seam implemented
 * but not declared (or a route prefix colliding with another plugin's)
 * fails composition instead of surprising the operator at runtime.
 */
export interface PluginCapabilities {
  /** Route prefixes this plugin mounts. */
  routes?: readonly PluginRouteCapability[];
  /** Implements `auditSink`. */
  auditSink?: boolean;
  /** Implements `outboxSink` and/or `afterCommit`. */
  outboxSink?: boolean;
  /** Implements `validateWrite`. */
  validateWrite?: boolean;
  /** Implements `writeSink`. */
  writeSink?: boolean;
  /** Subscribes to the realtime event bus in `register`. */
  events?: boolean;
}

/**
 * What a plugin route is about to do, passed to `authorize` so a
 * deployment can separate read access from writes, bulk clears and
 * outbound sends (C4) instead of one gate for the whole plugin:
 *
 * - `read` — list/get and pure previews (render/validate/convert/test
 *   rule evaluation that touches no stored object and sends nothing).
 * - `write` — create/update/delete of one object.
 * - `clear` — bulk clear of a log/collection.
 * - `send` — outbound delivery (email send, webhook test ping).
 */
export type PluginAuthorizeAction = "read" | "write" | "clear" | "send";

/** Context handed to `authorize` as its third argument. */
export interface PluginAuthorizeContext {
  action: PluginAuthorizeAction;
  pluginName: string;
  method: string;
  path: string;
}

/**
 * Classifies a plugin route into an authorize action. The shared guard
 * applies this to every route, so first-party and third-party plugins
 * get the same read/write/clear/send separation. Pure-preview POSTs
 * (render/validate/convert, automation/notification rule test) are
 * `read`; the webhook test ping actually sends, so it is `send`.
 */
export function pluginAuthorizeActionFor(
  method: string,
  path: string,
  pluginName?: string
): PluginAuthorizeAction {
  const verb = method.toUpperCase();
  if (verb === "GET" || verb === "HEAD" || verb === "OPTIONS") return "read";
  const segments = path.split("/").filter(Boolean);
  const last = segments[segments.length - 1] ?? "";
  if (last === "clear") return "clear";
  if (last === "send") return "send";
  if (last === "test" && pluginName === "webhooks") return "send";
  if (["render", "validate", "convert", "test"].includes(last)) return "read";
  return "write";
}

/**
 * Authorization for a plugin's routes. Fail-closed: without `authorize`
 * and without explicit `public: true`, every plugin route answers 403.
 * The third `authorize` argument carries the route's
 * {@link PluginAuthorizeAction}; existing two-argument hooks keep
 * working unchanged (they simply authorize every action alike).
 */
export interface PluginAuthorization<AppContext = unknown> {
  authorize?: (
    c: PluginRequestContext<AppContext>,
    appContext: AppContext,
    context: PluginAuthorizeContext
  ) => boolean | Promise<boolean>;
  /** Explicitly serve plugin routes without authorization. Default false. */
  public?: boolean;
  /** Human-readable denial message. */
  message?: string;
}

/** Options every first-party plugin factory accepts for its routes. */
export type PluginRouteOptions<AppContext = unknown> =
  PluginAuthorization<AppContext> & {
    /**
     * Declared deployment shape for standalone factory use (P0.6).
     * When the plugin is mounted through `createApp`, the app-level
     * `runtime`/`state` threaded via `PluginContext` take precedence.
     */
    runtime?: RuntimeKind;
    state?: RuntimeStateConfig;
  };

/**
 * The shared fail-closed plugin route guard. The kernel applies it to every
 * route a plugin registers; it is also exported for plugins that mount
 * routes through other surfaces. Returns a denial `Response`, or `null`
 * when the request may proceed.
 */
export function createPluginRouteGuard<AppContext = unknown>(
  authorization: PluginAuthorization<AppContext> | undefined,
  pluginName: string
): (
  c: PluginRequestContext<AppContext>
) => Promise<Response | null> {
  return async (c) => {
    const message =
      authorization?.message ??
      `Unauthorized to manage ${pluginName}.`;
    if (!authorization?.authorize) {
      // No authorize hook: only explicit public access may proceed.
      return authorization?.public === true
        ? null
        : c.json({ error: message }, 403);
    }
    const appContext = (c.get("appContext") ?? {}) as AppContext;
    const method = c.req.method ?? "GET";
    const path = c.req.path ?? "";
    const ok = await authorization.authorize(c, appContext, {
      action: pluginAuthorizeActionFor(method, path, pluginName),
      pluginName,
      method,
      path,
    });
    return ok ? null : c.json({ error: message }, 403);
  };
}

/**
 * Marker the kernel sets on the guarded app surface it hands to plugins.
 * `guardPluginApp` checks it so routes are never guarded twice.
 */
export const PLUGIN_GUARDED_APP: unique symbol = Symbol.for(
  "honocube.pluginGuardedApp"
) as never;

/**
 * Wraps an app surface so every route registered through it runs the
 * shared fail-closed guard first. The kernel already hands plugins a
 * guarded app; first-party factories call this so direct registration
 * (tests, custom hosts) fails closed too. No-op on a kernel-guarded app.
 */
export function guardPluginApp<AppContext = unknown>(
  app: PluginApp<AppContext>,
  authorization: PluginAuthorization<AppContext> | undefined,
  pluginName: string
): PluginApp<AppContext> {
  const marked = app as PluginApp<AppContext> & Record<symbol, unknown>;
  if (marked[PLUGIN_GUARDED_APP]) return app;
  const guard = createPluginRouteGuard(authorization, pluginName);
  const guardMiddleware: PluginMiddleware<AppContext> = async (c, next) => {
    const denied = await guard(c);
    if (denied) return denied;
    await next();
  };
  const wrapped: Record<string | symbol, unknown> = Object.create(app);
  for (const method of ["get", "post", "put", "patch", "delete", "all", "use"] as const) {
    const original = app[method].bind(app) as (
      path: string,
      ...handlers: unknown[]
    ) => unknown;
    wrapped[method] = (path: string, ...handlers: unknown[]) =>
      handlers.length > 0
        ? original(path, guardMiddleware, ...handlers)
        : original(path, ...handlers);
  }
  wrapped[PLUGIN_GUARDED_APP] = true;
  return wrapped as unknown as PluginApp<AppContext>;
}

/** A Honocube plugin. */
export interface Plugin<AppContext = unknown> {
  /** Unique plugin id ("audit", "webhooks", …). Duplicates fail startup. */
  name: string;
  /** Plugin's own version, for diagnostics. */
  version?: string;
  /**
   * Plugin API version this plugin was written against. Must equal
   * `PLUGIN_API_VERSION`; a mismatch fails startup with a clear error.
   */
  apiVersion: PluginApiVersion;
  /** Declared seams and route prefixes, validated at startup. */
  capabilities?: PluginCapabilities;
  /**
   * Permission strings this plugin's routes conceptually require, declared
   * for auditability (enforcement is the `authorization.authorize` hook).
   */
  permissions?: readonly string[];
  /** Route authorization. Omitted = fail-closed (403) unless public. */
  authorization?: PluginAuthorization<AppContext>;
  /** Called once at app assembly — mount routes here (synchronous). */
  register(ctx: PluginContext<AppContext>): void;
  /**
   * Boot work started at construction (e.g. metadata seeding).
   * Await it at startup to surface failures before serving and to
   * keep first-request writes off the seeding path; the kernel
   * also prepares writes outside the transaction when a
   * validateWrite plugin is installed, so an un-awaited seed
   * cannot deadlock a single-connection driver.
   */
  ready?: Promise<void>;
  /**
   * Kernel audit seam: receives the entries the kernel builds on mutations
   * (diffs included). Implementations persist through their own store port.
   */
  auditSink?(entry: AuditEntry): void | Promise<void>;
  /**
   * Kernel outbox seam (RFC 0002 §3.4): receives outbox records inside the
   * mutation transaction. Implementations persist through their own store
   * port and deliver after commit.
   */
  outboxSink?(
    entry: OutboxRecord,
    tx: PluginTransaction,
    c: PluginRequestContext<AppContext>,
    appContext: AppContext,
    enlistment?: OutboxEnlistmentContext
  ): void | Promise<void>;
  /**
   * Declare that `outboxSink` enlists its insert in the write batch
   * (or defers itself) via the enlistment context. Non-enlisting
   * plugins are deferred to after-commit in batch mode, or refused
   * under `atomicity.strictOutboxEnlistment`.
   */
  outboxSinkEnlists?: boolean;
  /** Mutation commit phase: runs after the resource transaction commits. */
  afterCommit?(
    entry: OutboxRecord,
    c: PluginRequestContext<AppContext>,
    appContext: AppContext
  ): void | Promise<void>;
  /**
   * Kernel write-validation seam: runs on create/update payloads before the
   * write. Returning `{ valid: false }` rejects the request with 422
   * (e.g. @honocube/metadata validating a payload `metadata` object).
   */
  validateWrite?(
    data: Record<string, unknown>,
    ctx: {
      resource: string;
      action: string;
      /**
       * Tenant the write belongs to, resolved by the kernel from
       * tenancy/existing row (C4). `null`/absent means no tenant could
       * be resolved — tenant-scoped validators/persistence must
       * not fall back to another tenant's (or global) values.
       */
      tenantId?: string | null;
      /**
       * The resource opted into per-resource metadata (`metadata: true`).
       * Authoritative over any store registration; absent only when a
       * caller invokes the seam directly, outside the kernel.
       */
      metadataEnabled?: boolean;
      /** The request's appContext, for validators that need the actor. */
      appContext?: AppContext;
    }
  ):
    | { valid: boolean; errors?: Record<string, string> }
    | Promise<{ valid: boolean; errors?: Record<string, string> }>;
  /**
   * Declare that `writeSink` enlists its statement in the write batch
   * (or defers itself) via the enlistment context. Non-enlisting
   * plugins are deferred to after-commit in batch mode, exactly like
   * non-enlisting outbox sinks.
   */
  writeSinkEnlists?: boolean;
  /**
   * Kernel write-persistence seam: runs inside the mutation
   * transaction (imperative path) or during batch assembly with an
   * enlistment context (driver-batch path), once per create/update
   * unit, after the record write. `data` is the client's original
   * payload for the unit. A throw rolls the whole write back on
   * transactional/batch drivers. This is how a payload `metadata`
   * object persists through @honocube/metadata's explicit value store
   * in the same atomic unit as the record — no second call.
   */
  writeSink?(
    data: Record<string, unknown>,
    ctx: PluginWriteContext<AppContext>,
    tx: PluginTransaction,
    c: PluginRequestContext<AppContext>,
    appContext: AppContext,
    enlistment?: OutboxEnlistmentContext
  ): void | Promise<void>;
}

/**
 * Identity helper for plugin authors: full type checking of the plugin
 * object at the definition site, no runtime cost.
 */
export function definePlugin<AppContext = unknown>(
  plugin: Plugin<AppContext>
): Plugin<AppContext> {
  return plugin;
}

/**
 * Internal-only extension implemented by first-party kernel-adjacent
 * packages (currently @honocube/import). NOT part of the public plugin
 * contract: the import executor receives kernel-owned internals (adapter,
 * write pipeline, tenancy) that third-party plugins must not depend on.
 * The context is intentionally opaque (`unknown`-typed) here; the kernel
 * and the implementing package agree on its shape internally.
 */
export interface InternalPlugin<AppContext = unknown>
  extends Plugin<AppContext> {
  importExecutor?(ctx: InternalImportContext): Promise<unknown>;
}

/** Opaque kernel-owned context handed to the internal import executor. */
export interface InternalImportContext {
  readonly __honocubeInternalImportContext?: unique symbol;
}
