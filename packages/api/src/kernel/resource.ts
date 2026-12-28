import { Hono, Context } from "hono";
import { assertNonAtomicStrategy, assertRuntimeConfig, assertStoreChoice } from "@honocube/contracts";
import { ApiError, errorBody, ValidationError } from "../utils/errors.js";
import { hasAtomicClaim, wrapLegacyIdempotencyStorage } from "../infra/idempotency.js";
import { createIdempotencyMiddleware } from "../kernel/idempotency-middleware.js";
import { createAdapterResolver, createStrategyResolver, createTransactionRunner } from "../data/execution.js";
import { createAuditSeams } from "../plugin/audit.js";
import { createPolicyEnforcer } from "../policy/index.js";
import { resolveAppContext } from "../policy/request-context.js";
import { validateFieldRules } from "../policy/access/field.js";
import { validateConstraints } from "./constraints.js";
import { checkAccessPreload, checkRowAccess } from "../policy/access/permission.js";
import { createProjector } from "../kernel/projection.js";
import { getTimestampFieldsFor } from "../kernel/timestamps.js";
import { createWithResolver } from "../kernel/with-resolver.js";
import { createEventPublisher } from "../events/publisher.js";
import { createServicePolicies } from "../infra/services.js";
import { createObservabilityMiddleware, recordObservedError } from "../infra/observability.js";
import { createRealtimePolicy } from "../http/realtime.js";
import { createUploadProcessor } from "../kernel/uploads.js";
import { generateSeriesNumber as generateSeriesNumberImpl } from "../kernel/naming-series.js";
import { listResources } from "../kernel/list.js";
import { resolveSearchStrategy } from "../data/search/engine.js";
import { batchUpdateResources } from "../kernel/batch-update.js";
import { batchCreateResources } from "../kernel/batch-create.js";
import { batchTransitionResources } from "../kernel/batch-transition.js";
import { transitionResource } from "../kernel/transition.js";
import { restoreResource } from "../kernel/restore.js";
import { batchDeleteResources } from "../kernel/batch-delete.js";
import { detailResource, slugResource } from "../kernel/detail.js";
import { createResource } from "../kernel/create.js";
import { updateResource } from "../kernel/update.js";
import { deleteResource } from "../kernel/delete.js";
import { aggregateResources } from "../kernel/aggregate.js";
import { syncDownstreamResource } from "../kernel/sync-downstream.js";
import { mountRealtimeEvents } from "../http/events.js";
import { mountImportRoutes } from "../kernel/import.js";
import { mountCustomActions } from "../kernel/actions.js";
import { createWritePipeline } from "../kernel/write-pipeline.js";
import { resolveResourceMethods, enabledOperations } from "../kernel/method-registry.js";
import { createTenancyResolver } from "../policy/tenancy.js";
import { isDefaultNotFound } from "../kernel/guards.js";
import type { ResourceConfig, AppConfig, ResourceApp, InferSelect, InferInsert, IdempotencyStorage } from "../types.js";

/**
 * Defines a resource router. The router composes middleware, idempotency,
 * workflow and audit/outbox seams, and registers every operation route through
 * the extracted kernel operations and http helpers. Call sites stay in
 * `createApp` (config defaults and public wiring) — this function owns the
 * resource pipeline only.
 */
export function defineResourceRouter<
  TTable,
  TSelect = InferSelect<TTable>,
  TInsert = InferInsert<TTable>,
  Env extends Record<string, unknown> = Record<string, unknown>,
  AppContext = any
>(
  config: ResourceConfig<TTable, TSelect, TInsert, Env, AppContext>,
  globalConfig: AppConfig<Env, AppContext>,
  symbols: {
    resourceConfig: symbol;
    realtimePolicy: symbol;
    recordAuthorizer: symbol;
    importService: symbol;
  }
): ResourceApp<Env, TSelect, TInsert> {
  const { resourceConfig: RESOURCE_CONFIG, realtimePolicy: REALTIME_POLICY, recordAuthorizer: RECORD_AUTHORIZER, importService: IMPORT_SERVICE } = symbols;
  const app = new Hono<{ Bindings: Env }>();

  // Fail-fast defaults (P0.6) for standalone defineResource callers who
  // bypass createApp's assertions; warn-once dedupes the createApp path.
  assertRuntimeConfig(globalConfig?.runtime, globalConfig?.state);
  if (globalConfig?.strategy === "none") {
    assertNonAtomicStrategy({
      runtime: globalConfig.runtime,
      state: globalConfig.state,
      warn: (message: string) => { if (globalConfig.logger?.warn) globalConfig.logger.warn(message); else console.warn(message); },
    });
  }

  const getAdapter = createAdapterResolver(globalConfig, config);
  const versionControl: { field: string; strategy: "optimistic" } | undefined =
    config.versionControl === true
      ? { field: "version", strategy: "optimistic" }
      : typeof config.versionControl === "object" && config.versionControl !== null
      ? {
          field: (config.versionControl as any).field || "version",
          strategy: (config.versionControl as any).strategy ?? "optimistic",
        }
      : undefined;

  (config as any).versionControl = versionControl;

  const methods = resolveResourceMethods(config.methods);
  // Fail fast on unrecognized field-rule shapes (H13): a typo'd rule must
  // throw here, not silently disable FLAC at request time.
  validateFieldRules(config);
  validateConstraints(config);
  // Startup warning: secret-looking columns not in `hidden` (and not
  // field-rule denied) will be returned by list/detail/create/update.
  // Clones shipped key_hash/token_hash readable this way — warn loud.
  {
    const hidden = new Set<string>([
      ...((config.hidden as string[] | undefined) ?? []),
      ...((config.writeOnly as string[] | undefined) ?? []),
    ]);
    const fieldRules: Record<string, any> = (config as any).fields ?? {};
    const columns = new Set<string>([
      ...Object.keys((config.table as any) ?? {}),
      ...Object.keys(fieldRules),
    ]);
    const secretLike = (name: string) =>
      /(^|_)(password|secret|api_?key|private_?key)($|_)/i.test(name) ||
      /(Hash|Secret|Password)$/.test(name) ||
      /(^|_)(access_?token|refresh_?token|token_?hash)($|_)/i.test(name) ||
      /^(keyHash|tokenHash|passwordHash)$/.test(name);
    const exposed = [...columns].filter((name) =>
      secretLike(name) && !hidden.has(name) && fieldRules[name]?.read !== false);
    if (exposed.length > 0) {
      const message =
        `[HonoCube] Resource '${config.name}': secret-looking field(s) ` +
        `${exposed.join(", ")} are not in hidden/writeOnly — they will be returned ` +
        `by list/detail/create/update. Add server-generated secrets to hidden, ` +
        `client-supplied secrets to writeOnly: [${exposed.map((f) => `"${f}"`).join(", ")}].`;
      if (globalConfig?.logger?.warn) globalConfig.logger.warn(message);
      else console.warn(message);
    }
  }
  if (config.pagination?.total !== undefined &&
      config.pagination.total !== "always" && config.pagination.total !== "never") {
    throw new Error(
      `Resource '${config.name}': pagination.total must be "always" or "never", got '${config.pagination.total}'.`
    );
  }
  // Dialect conformance, startup where possible: with a concrete
  // (non-factory) adapter the dialect/driver are known now, so a
  // search strategy that cannot run on this dialect refuses at
  // define time instead of degrading to LIKE per request, and a
  // Workers runtime with an unidentified driver (minified bundles
  // destroy constructor-name detection) must declare its driver
  // explicitly. Factory adapters (per-request bindings) validate on
  // first use through the same resolveSearchStrategy / capabilities.
  {
    const concreteAdapter: any = config.adapter ?? globalConfig?.adapter;
    if (concreteAdapter && typeof concreteAdapter !== "function") {
      const dialect = concreteAdapter.getDialect?.() ??
        concreteAdapter.capabilities?.()?.dialect;
      if (config.search && dialect) {
        resolveSearchStrategy(config.search, dialect);
      }
      if ((globalConfig as any)?.runtime === "workers") {
        const driver = concreteAdapter.capabilities?.()?.driver;
        if (!driver || driver === "unknown") {
          throw new Error(
            `Resource '${config.name}': runtime "workers" with an unidentified database driver. ` +
            `Minified Workers bundles destroy constructor-name driver detection, so pass an ` +
            `explicit driver to createDrizzleAdapter (e.g. driver: "d1") \u2014 atomicity ` +
            `capabilities are never guessed.`
          );
        }
      }
    }
  }
  // Audit Configuration Resolution — the kernel computes the entry (diffs,
  // masking, actor) and fans it out to plugins' auditSink (RFC 0003 Phase
  // 3.1). Persistence lives in @honocube/audit or a custom plugin.
  // Sinks resolve at call time: createApp plugins arrive via globalConfig,
  // and defineApi attaches its plugins to the resource config afterwards.
  const {
    shouldAuditAction, auditConfigObj, auditExcludeFields,
    auditMaskFields, auditMaskString, resolveActorId, dispatchAudit,
    runWriteValidation, persistWritePlugins,
    shouldRecordOutboxEvent, createOutboxEntry, persistOutboxEntry, assertBatchOutboxEnlistment,
  } = createAuditSeams(globalConfig, config);

  // Register parent lock relations if defined
  if (config.workflow?.lockRelations && globalConfig) {
    const locks: any[] = ((globalConfig as any)._workflowLocks = (globalConfig as any)._workflowLocks ?? []);
    for (const item of config.workflow.lockRelations) {
      const relName = typeof item === "string" ? item : item.relation;
      const rel = config.relations?.many?.find(r => r.name === relName);
      if (rel) {
        const editableStates = typeof item === "object" && item.editableStates
          ? item.editableStates
          : (config.workflow.editableStates ?? [config.workflow.initial ?? "draft"]);

        locks.push({
          childTable: rel.table,
          foreignKey: rel.foreignKey,
          parentTable: config.table,
          parentReferenceKey: rel.referenceKey ?? "id",
          parentStatusField: config.workflow.field ?? "status",
          parentInitialStatus: config.workflow.initial ?? "draft",
          editableStates,
        });
      }
    }
  }

  const checkWorkflowParentLock = async (adapter: any, record: any) => {
    if (config.workflow?.parentLock) {
      const pLock = config.workflow.parentLock;
      const parentId = record[pLock.foreignKey];
      if (parentId !== undefined && parentId !== null) {
        const refKey = pLock.referenceKey ?? "id";
        const statusField = pLock.field ?? "status";
        const initialStatus = pLock.initial ?? "draft";
        const editableStates = pLock.editableStates ?? [initialStatus];

        const parentRecord: any = await adapter.findFirst(pLock.table, {
          where: (cols: any, { eq }: any) => eq(cols[refKey], parentId),
        });

        if (parentRecord) {
          const parentStatus = parentRecord[statusField] ?? initialStatus;
          if (!editableStates.includes(parentStatus)) {
            throw new ApiError(
              403,
              "WORKFLOW_LOCKED",
              `Cannot modify or delete record: parent document is in locked state '${parentStatus}'.`,
              { parentStatus, editableStates }
            );
          }
        }
      }
    }

    // Also check workflow locks declared by relations
    const locks: any[] = (globalConfig as any)?._workflowLocks ?? [];
    const relatedLocks = locks.filter(
      (l: any) => l.childTable === config.table
    );
    for (const pLock of relatedLocks) {
      const parentId = record[pLock.foreignKey];
      if (parentId !== undefined && parentId !== null) {
        const refKey = pLock.parentReferenceKey ?? "id";
        const statusField = pLock.parentStatusField ?? "status";
        const initialStatus = pLock.parentInitialStatus ?? "draft";
        const editableStates = pLock.editableStates ?? [initialStatus];

        const parentRecord: any = await adapter.findFirst(pLock.parentTable, {
          where: (cols: any, { eq }: any) => eq(cols[refKey], parentId),
        });

        if (parentRecord) {
          const parentStatus = parentRecord[statusField] ?? initialStatus;
          if (!editableStates.includes(parentStatus)) {
            throw new ApiError(
              403,
              "WORKFLOW_LOCKED",
              `Cannot modify or delete record: parent document is in locked state '${parentStatus}'.`,
              { parentStatus, editableStates }
            );
          }
        }
      }
    }
  };

  // Request-scoped snapshot: resolved once per request, shared by every
  // surface (handlers, idempotency, realtime, actions, import).
  const getContext = async (c: Context) => resolveAppContext(c, globalConfig) as Promise<AppContext>;

  /**
   * Resolves the execution strategy to use for a request.
   *
   * The `batch` strategy requires the underlying driver to expose
   * `db.batch()`. Only some Drizzle drivers do — `d1`, `libsql`, `neon-http`
   * and `sqlite-proxy` do; `postgres-js`, `node-postgres`, `mysql2` and
   * `better-sqlite3` do not. On those drivers `tx.batch` is undefined and
   * calling it throws "tx.batch is not a function", so a request would fail
   * with a 500.
   *
   * When the driver cannot batch, we fall back to `transaction`, which is
   * atomic on every driver that supports transactions. This keeps the
   * "all or nothing" guarantee that `batch` provides rather than silently
   * degrading to non-atomic sequential writes.
   *
   * Adapters that do not implement `supportsBatch()` are assumed to support
   * batching, because `batch()` is a required member of the adapter
   * interface.
   */
  const resolveStrategy = createStrategyResolver(globalConfig);

  // Observability first so timing covers everything (opt-in).
  const observabilityMiddleware = createObservabilityMiddleware(
    globalConfig?.observability, globalConfig?.logger, config.name
  );
  if (observabilityMiddleware) app.use(observabilityMiddleware);

  // Apply Global App Middleware
  if (globalConfig?.middleware) {
    app.use(...globalConfig.middleware);
  }

  // Apply Local Resource Middleware
  if (config.middleware) {
    app.use(...config.middleware);
  }

  // Idempotency Engine (P0.2 / H5): atomic claim, authorize before
  // replay, cache 2xx only. See kernel/idempotency-middleware.ts.
  const isIdempotencyEnabled =
    config.idempotency?.enabled !== undefined
      ? config.idempotency.enabled
      : globalConfig?.idempotency?.enabled !== undefined
      ? globalConfig.idempotency.enabled
      : Boolean(config.idempotency || globalConfig?.idempotency);

  const idempotencyTtlMs: number =
    config.idempotency?.ttlMs ??
    globalConfig?.idempotency?.ttlMs ??
    86400000; // 24 hours
  const idempotencyLeaseMs: number =
    config.idempotency?.leaseMs ??
    globalConfig?.idempotency?.leaseMs ??
    Math.min(idempotencyTtlMs, 60000);

  // No per-resource memory fallback: storage is app-level (createApp
  // supplies a shared memory default) or explicitly configured, so two
  // resources never silently split the key space.
  const resolveIdempotencyStorage = (): IdempotencyStorage => {
    const configured = config.idempotency?.storage ?? globalConfig?.idempotency?.storage ?? (globalConfig as any)?._defaultIdempotencyStorage;
    if (!configured) {
      throw new Error(
        `Idempotency is enabled for resource "${config.name}" but no storage is configured. ` +
        `Pass idempotency.storage (app or resource level); there is no per-resource memory fallback.`
      );
    }
    // Fail-fast defaults (P0.6): the app-level implicit memory storage
    // is tagged "implicit", so enabling idempotency on a resource
    // under a declared workers/node-multi runtime refuses here even
    // when createApp could not know idempotency would be enabled. An
    // explicitly passed memory storage warns and is allowed.
    assertStoreChoice({
      concern: "idempotency",
      store: configured,
      runtime: globalConfig?.runtime,
      state: globalConfig?.state,
      warn: (message: string) => { if (globalConfig?.logger?.warn) globalConfig.logger.warn(message); else console.warn(message); },
      guidance:
        "Pass idempotency.storage implementing claim/complete/release over a " +
        "shared store — e.g. createSqliteIdempotencyStorage(adapter) over the " +
        "idempotency_keys table (README \"Idempotency storage\").",
    });
    if (hasAtomicClaim(configured)) return configured;
    const allowLegacy =
      config.idempotency?.allowLegacyStorage ?? globalConfig?.idempotency?.allowLegacyStorage;
    if (!allowLegacy) {
      throw new Error(
        `Idempotency storage for resource "${config.name}" does not implement the atomic ` +
        `claim/complete/release port (legacy get/set only): two concurrent requests could ` +
        `both execute. Implement claim/complete/release, or set ` +
        `idempotency.allowLegacyStorage: true to accept the non-atomic legacy behaviour.`
      );
    }
    globalConfig?.logger?.warn?.(
      `[HonoCube] Legacy idempotency storage for resource "${config.name}": claim is not atomic.`
    );
    return wrapLegacyIdempotencyStorage(configured);
  };
  const idempotencyStorage: IdempotencyStorage | undefined =
    isIdempotencyEnabled ? resolveIdempotencyStorage() : undefined;

  // A cached response may only be replayed to its owning caller: keys are
  // namespaced by tenant (when tenancy applies) AND actor — including
  // deployments without tenancy, where the raw key was previously shared
  // across actors (H5).
  const scopedIdempotencyKey = async (c: Context<{ Bindings: Env }>, rawKey: string): Promise<string> => {
    const appContext = await getContext(c);
    const actorId = await resolveActorId(c, appContext);
    const actorScope = actorId != null && actorId !== "" ? String(actorId) : "anonymous";
    const resourceSkipsTenancy =
      config.tenancy === false ||
      (typeof config.tenancy === "object" && (config.tenancy as any).skip === true);
    if (!globalConfig?.tenancy || resourceSkipsTenancy) {
      return `idemp:v2:${JSON.stringify({ actor: actorScope })}:${rawKey}`;
    }
    const tenancy = await resolveTenancyContext(c, appContext, getAdapter(c));
    const tenantVal = tenancy.tenantVal;
    const isEmpty =
      tenantVal === undefined || tenantVal === null || tenantVal === "" ||
      (Array.isArray(tenantVal) && tenantVal.length === 0);
    if (isEmpty) {
      throw new ApiError(
        400,
        "IDEMPOTENCY_TENANT_REQUIRED",
        "Idempotency requires a resolvable tenant identifier for this resource."
      );
    }
    const tenantIds = (tenancy.isBypassed
      ? []
      : (Array.isArray(tenantVal) ? tenantVal : [tenantVal]))
      .map(String)
      .sort();
    return `idemp:v2:${JSON.stringify({ ...(tenancy.isBypassed ? { bypass: true } : { tenants: tenantIds }), actor: actorScope })}:${rawKey}`;
  };

  const { evaluateFieldRule, sanitizeWritePayload, checkAccess, enforceWorkflowMutation } =
    createPolicyEnforcer(globalConfig, config);

  if (isIdempotencyEnabled && idempotencyStorage) {
    const replayAction = (c: any): string => {
      const path = c.req.path as string;
      const method = c.req.method.toUpperCase();
      if (path.includes("/batch-create")) return "batch-create";
      if (path.includes("/batch-update")) return "batch-update";
      if (path.includes("/batch-delete")) return "batch-delete";
      if (path.includes("/batch-transition")) return "batch-transition";
      if (path.endsWith("/transition")) return "transition";
      if (path.endsWith("/restore")) return "restore";
      if (path.endsWith("/import")) return "import";
      if (path.endsWith("/sync-downstream")) return "sync-downstream";
      if (method === "DELETE") return "delete";
      if (method === "PATCH" || method === "PUT") return "update";
      return "create";
    };
    app.use("*", createIdempotencyMiddleware({
      storage: idempotencyStorage,
      ttlMs: idempotencyTtlMs,
      leaseMs: idempotencyLeaseMs,
      scopedKey: scopedIdempotencyKey,
      authorizeReplay: async (c: any) => {
        const appContext = await getContext(c);
        try {
          await checkAccess(appContext, replayAction(c) as any, undefined);
        } catch (err) {
          if (err instanceof ApiError) throw err;
          // A record-dependent authorize callback cannot be evaluated
          // for a cached body; deny the replay rather than leak it.
          throw ApiError.forbidden();
        }
      },
      logger: globalConfig?.logger,
    }));
  }
  const generateSeriesNumber = (
    data: any, appContext: any, tenancy: any, tx: any, localSeriesTracker?: Map<string, number>
  ): Promise<string> =>
    generateSeriesNumberImpl(config, globalConfig, data, appContext, tenancy, tx, localSeriesTracker);

  const { finalize } = createProjector(globalConfig, config, evaluateFieldRule);

  const getTimestampFields = () => getTimestampFieldsFor(config);

  const { resolveTenancyContext, buildConstraintConditions, buildRecordPredicate } =
    createTenancyResolver(globalConfig, config);

  const resolveWith = createWithResolver(config);



  const { emitEvent } = createEventPublisher(globalConfig, config);

  /**
   * Builds the cache key for a response, or returns `null` when the response
   * must not be cached.
   *
   * The key has to identify the caller. `scope` and `transform` both depend
   * on the app context, so two callers sending the same query can be owed
   * different rows — a key without a caller dimension hands the first
   * caller's response to the second one.
   *
   * The caller dimension comes from `cache.keyBy`. When it is missing, or
   * when it returns nothing for this caller, the response is served from the
   * database and nothing is read from or written to the cache — sharing one
   * key between callers would leak rows between them.
   */
  const { getCacheKey, invalidateCache, checkRateLimit } =
    createServicePolicies(globalConfig, config);


  // Realtime event-stream policy: composed here after the policy, tenancy and
  // rate-limit closures exist, and attached to the resource for the composed
  // global stream.
  const realtimeSubscription = createRealtimePolicy(
    globalConfig, config, checkRateLimit, checkAccess, resolveTenancyContext, getAdapter, methods
  );
  (app as any)[REALTIME_POLICY] = realtimeSubscription;

  // Record-authorization seam for plugins acting on one composed
  // record (metadata values): exactly the resource route's own
  // sequence — record-independent policy before load (403, same for
  // missing ids), scoped/tenanted row load, row-level policy (404).
  // Editing a record's metadata therefore needs the same permission
  // as editing the record; there is no plugin-side shortcut.
  (app as any)[RECORD_AUTHORIZER] = async (
    c: any,
    appContext: any,
    action: "detail" | "update",
    recordId: string
  ) => {
    try {
      await checkAccessPreload(checkAccess, appContext, action);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        return { allowed: false, status: 403 };
      }
      throw err;
    }
    const adapter = getAdapter(c);
    const tenancy = await resolveTenancyContext(c, appContext, adapter);
    const predicate = buildRecordPredicate(
      recordId,
      appContext,
      adapter,
      action === "update"
        ? tenancy.writeTenantCondition || tenancy.tenantCondition
        : tenancy.tenantCondition
    );
    const record = await adapter.findFirst(config.table, { where: predicate });
    if (!record) return { allowed: false, status: 404 };
    try {
      await checkRowAccess(checkAccess, appContext, action, record);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        return { allowed: false, status: 404 };
      }
      throw err;
    }
    return { allowed: true };
  };

  /**
   * Helper to process file uploads in payload
   */
  const processUploads = (data: any, localConfig: any = config): Promise<any> =>
    createUploadProcessor(globalConfig)(data, localConfig);

  if (methods.has("list")) {
    app.get("/", async (c) => listResources({
      config, globalConfig, getAdapter, getContext,
      checkRateLimit, checkAccess, resolveTenancyContext, getCacheKey, resolveWith, finalize,
    }, c));
  }

  const runTransaction = createTransactionRunner(getAdapter, resolveStrategy);

  // The one write pipeline every mutation surface runs through
  // (epic #384 phase 3): authorize, FLAC, workflow, hooks, validator,
  // re-sanitization, relations, outbox/audit/event/search/cache.
  const writePipeline = createWritePipeline({
    config, globalConfig, checkAccess, checkWorkflowParentLock,
    enforceWorkflowMutation, sanitizeWritePayload, evaluateFieldRule, runWriteValidation,
    generateSeriesNumber, getTimestampFields, resolveStrategy,
    runTransaction, versionControl,
    shouldRecordOutboxEvent, createOutboxEntry, persistOutboxEntry, assertBatchOutboxEnlistment,
    persistWritePlugins,
    shouldAuditAction, resolveActorId, dispatchAudit, auditConfigObj,
    auditExcludeFields, auditMaskFields, auditMaskString,
    emitEvent, invalidateCache,
  });
  if (methods.has("batch-create")) {
    app.post("/batch-create", async (c) => batchCreateResources({
      config, getAdapter, getContext, checkRateLimit, checkAccess,
      resolveTenancyContext, processUploads, writePipeline, finalize,
    }, c));
  }

  if (methods.has("batch-update")) {
    app.patch("/batch-update", async (c) => batchUpdateResources({
      config, getAdapter, getContext, checkRateLimit, checkAccess,
      resolveTenancyContext, buildConstraintConditions, buildRecordPredicate, writePipeline, finalize,
    }, c));
  }

  // Workflow transitions mount only on explicit opt-in AND a configured
  // workflow (method registry requiresConfig, epic #384 phase 5).
  if (methods.has("batch-transition") && config.workflow) {
    app.post("/batch-transition", async (c) => batchTransitionResources({
      config, getAdapter, getContext, checkRateLimit, checkAccess,
      resolveTenancyContext, buildConstraintConditions, buildRecordPredicate,
      writePipeline, finalize,
    }, c));
  }

  if (methods.has("transition") && config.workflow) {
    app.post("/:id/transition", async (c) => transitionResource({
      config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess,
      resolveTenancyContext, buildRecordPredicate, writePipeline, versionControl,
      finalize, resolveWith,
    }, c));
  }

  // Restore mounts only on explicit opt-in AND a configured softDelete
  // (method registry requiresConfig, epic #384 phase 6).
  if (methods.has("restore") && config.softDelete) {
    app.post("/:id/restore", async (c) => restoreResource({
      config, getAdapter, getContext, checkRateLimit, checkAccess,
      resolveTenancyContext, buildConstraintConditions, writePipeline,
      finalize, resolveWith,
    }, c));
  }

  if (methods.has("batch-delete")) {
    app.post("/batch-delete", async (c) => batchDeleteResources({
      config, getAdapter, getContext, checkRateLimit, checkAccess,
      resolveTenancyContext, buildConstraintConditions, buildRecordPredicate, writePipeline,
    }, c));
  }


  // Aggregate mounts only on explicit opt-in via methods (issue #382);
  // config.aggregate carries settings, it no longer mounts by presence.
  const isAggregateEnabled = enabledOperations(methods, config).some((op) => op.name === "aggregate");
  if (isAggregateEnabled) {
    const handleAggregate = (c: any) => aggregateResources({
      config, globalConfig, getAdapter, getContext,
      checkRateLimit, checkAccess, resolveTenancyContext, getCacheKey, getTimestampFields,
    }, c);

    app.get("/aggregate", handleAggregate);
  }

  // Realtime Resource Event Stream (SSE)
  mountRealtimeEvents(app, globalConfig, config, realtimeSubscription, methods);

  // Hierarchical Multi-Company Master Data Synchronization (Issue #137).
  // Opt-in only: hierarchy / inheritFromParent / masterData /
  // allowDownstreamSync: true alone mount nothing — this cross-tenant
  // write surface exists only when "sync-downstream" is named in
  // `methods`. allowDownstreamSync: false is a veto. Selecting the
  // method without the prerequisites fails startup instead of mounting
  // a route that can only refuse (or, worse, guess) at request time.
  if (methods.has("sync-downstream")) {
    const resourceTenancy = typeof config.tenancy === "object" ? config.tenancy : undefined;
    if (resourceTenancy?.allowDownstreamSync === false) {
      throw new Error(
        `Resource '${config.name}' selects method 'sync-downstream' but sets tenancy.allowDownstreamSync: false. ` +
        `Remove the method or the veto.`
      );
    }
    if (!globalConfig?.tenancy || config.tenancy === false || resourceTenancy?.skip === true) {
      throw new Error(
        `Resource '${config.name}' selects method 'sync-downstream' but tenancy is disabled for it. ` +
        `Downstream sync requires global tenancy and a tenanted resource.`
      );
    }
    if (!globalConfig.tenancy.hierarchy?.getSubsidiaryIds) {
      throw new Error(
        `Resource '${config.name}' selects method 'sync-downstream' but no subsidiary resolver is configured. ` +
        `Set tenancy.hierarchy.getSubsidiaryIds in createApp so sync targets are authoritative.`
      );
    }
    app.post("/sync-downstream", async (c) => syncDownstreamResource({
      config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess,
      resolveTenancyContext, writePipeline, versionControl,
    }, c));
  }

  if (methods.has("detail")) {
    app.get("/:id", async (c) => detailResource({
      config, globalConfig, getAdapter, getContext,
      checkRateLimit, checkAccess, resolveTenancyContext, resolveWith, finalize, versionControl,
    }, c, c.req.param("id")!));
  }

  if (config.slugs) {
    for (const slugField of config.slugs) {
      app.get(`/${slugField}/:value`, async (c) => slugResource({
        config, globalConfig, getAdapter, getContext,
        checkRateLimit, checkAccess, resolveTenancyContext, resolveWith, finalize, versionControl,
      }, c, slugField, c.req.param("value")));
    }
  }
  if (methods.has("create")) {
    app.post("/", async (c) => createResource({
      config, getAdapter, getContext, checkRateLimit, checkAccess,
      resolveTenancyContext, processUploads, writePipeline, finalize, resolveWith,
    }, c));
  }

  if (methods.has("update")) {
    const handleUpdate = async (c: Context<{ Bindings: Env }>) => updateResource({
      config, getAdapter, getContext, checkRateLimit, checkAccess,
      resolveTenancyContext, buildRecordPredicate, processUploads,
      writePipeline, versionControl, finalize, resolveWith,
    }, c);

    app.patch("/:id", handleUpdate);
    // Documented exception (method registry): PUT is a partial-update
    // alias of PATCH until its removal PR.
    app.put("/:id", handleUpdate);
  }

  if (methods.has("delete")) {
    app.delete("/:id", async (c) => deleteResource({
      config, getAdapter, getContext, checkRateLimit, checkAccess,
      resolveTenancyContext, buildRecordPredicate, writePipeline, versionControl,
    }, c));
  }

  // Import Engine
  const { importRows } = mountImportRoutes(app, {
    config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, buildConstraintConditions, writePipeline,
    emitEvent, invalidateCache, versionControl, methods, finalize,
  });
  (app as any)[IMPORT_SERVICE] = importRows;
  // Custom Actions
  mountCustomActions(app, { config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess });

  /**
   * Answers a request that no route of this resource handled.
   *
   * A path that is not registered under the resource — `/posts/1/2`, or a
   * collection whose `list` method is switched off — used to fall through to
   * Hono's default not-found handler, which answers with a bare
   * `404 Not Found` text body. The very same failure on a registered path
   * (a record that does not exist) answered with the error envelope, so a
   * client parsing that envelope got a parse error instead of a structured
   * error.
   *
   * The handler calls `next()` first, so a route the application registered
   * under the resource's path still wins, and a not-found handler the
   * application installed itself is left alone.
   */
  app.all("*", async (c, next) => {
    await next();

    // Something answered the request — keep that response.
    if (c.finalized && !(await isDefaultNotFound(c.res))) {
      return c.res;
    }

    const response = c.json(
      errorBody(
        new ApiError(404, "NOT_FOUND", "Not Found", {
          path: c.req.path,
          method: c.req.method,
        })
      ),
      404
    );

    // Assigning the response to `c.res` as well keeps it in place when the
    // handler chain already produced a response of its own.
    c.res = response;

    return c.res;
  });

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      // 5xx root causes reach observability.onError even though
      // this handler converts the throw into the error envelope
      // before the observability middleware resumes.
      if (err.status >= 500) recordObservedError(c, err, false);
      if (err.headers) {
        for (const [k, v] of Object.entries(err.headers)) {
          c.header(k, v);
        }
      }
      return c.json(errorBody(err), err.status);
    }
    if (err instanceof ValidationError) {
       return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: err.message, details: err.issues } }, 400);
    }
    if (err.name === "ZodError") {
       return c.json(errorBody({ code: "VALIDATION_ERROR", message: "Validation failed", details: (err as any).issues }), 400);
    }

    // Use the framework logger for unexpected errors, and stash
    // the root cause for observability.onError (marked logged so
    // the middleware does not log it a second time).
    globalConfig?.logger?.error("Internal Error:", err);
    recordObservedError(c, err, true);

    // Unexpected errors are detailed only in server-side logs. Exposing
    // driver/SQL/integration messages to clients can disclose schema details,
    // table/column names, connection credentials, or hints useful to recon.
    return c.json({ success: false, error: { code: "INTERNAL_ERROR", message: "Internal Server Error" } }, 500);
  });

  (app as any)[RESOURCE_CONFIG] = config;
  return app as any as ResourceApp<Env, TSelect, TInsert>;;
}
