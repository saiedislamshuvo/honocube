import { Hono, Context } from "hono";
import { ApiError, errorBody, ValidationError } from "../utils/errors.js";
import { createMemoryIdempotencyStorage, computeFingerprint } from "../utils/idempotency.js";
import { createAdapterResolver, createStrategyResolver, createTransactionRunner } from "../data/execution.js";
import { createAuditSeams } from "../extensions/audit.js";
import { createPolicyEnforcer } from "../policy/index.js";
import { createProjector } from "../kernel/projection.js";
import { getTimestampFieldsFor } from "../kernel/timestamps.js";
import { createWithResolver } from "../kernel/with-resolver.js";
import { createEventPublisher } from "../events/publisher.js";
import { createServicePolicies } from "../infra/services.js";
import { createRealtimePolicy } from "../http/realtime.js";
import { createUploadProcessor } from "../kernel/uploads.js";
import { generateSeriesNumber as generateSeriesNumberImpl } from "../kernel/naming-series.js";
import { listResources } from "../kernel/list.js";
import { batchUpdateResources } from "../kernel/batch-update.js";
import { batchToggleResources } from "../kernel/batch-toggle.js";
import { batchDeleteResources } from "../kernel/batch-delete.js";
import { detailResource, slugResource } from "../kernel/detail.js";
import { createResource } from "../kernel/create.js";
import { updateResource } from "../kernel/update.js";
import { toggleResource } from "../kernel/toggle.js";
import { deleteResource } from "../kernel/delete.js";
import { aggregateResources } from "../kernel/aggregate.js";
import { syncDownstreamResource } from "../kernel/sync-downstream.js";
import { mountRealtimeEvents } from "../http/events.js";
import { mountImportRoutes } from "../kernel/import.js";
import { mountCustomActions } from "../kernel/actions.js";
import { createTenancyResolver } from "../tenancy/index.js";
import { isDefaultNotFound } from "../kernel/guards.js";
import { syncRelations } from "./relations.js";
import { occFailedError } from "../utils/occ.js";
import { validateWith } from "../core/validation.js";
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
  }
): ResourceApp<Env, TSelect, TInsert> {
  const { resourceConfig: RESOURCE_CONFIG, realtimePolicy: REALTIME_POLICY } = symbols;
  const app = new Hono<{ Bindings: Env }>();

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

  const methods = new Set(config.methods ?? ["list", "detail", "create", "update", "delete"]);
  // Audit Configuration Resolution — the kernel computes the entry (diffs,
  // masking, actor) and fans it out to features' auditSink (RFC 0003 Phase
  // 3.1). Persistence lives in @honocube/audit or a custom feature.
  // Sinks resolve at call time: createApp features arrive via globalConfig,
  // and defineApi attaches its features to the resource config afterwards.
  const {
    shouldAuditAction, auditConfigObj, auditExcludeFields,
    auditMaskFields, auditMaskString, resolveActorId, dispatchAudit,
    getOutboxFeatures, runWriteValidation,
    shouldRecordOutboxEvent, createOutboxEntry, persistOutboxEntry,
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

  const getContext = async (c: Context) => (globalConfig?.getContext ? await globalConfig.getContext(c) : {}) as AppContext;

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

  // Apply Global App Middleware
  if (globalConfig?.middleware) {
    app.use(...globalConfig.middleware);
  }

  // Apply Local Resource Middleware
  if (config.middleware) {
    app.use(...config.middleware);
  }

  // Idempotency Engine
  const isIdempotencyEnabled =
    config.idempotency?.enabled !== undefined
      ? config.idempotency.enabled
      : globalConfig?.idempotency?.enabled !== undefined
      ? globalConfig.idempotency.enabled
      : Boolean(config.idempotency || globalConfig?.idempotency);

  const idempotencyStorage: IdempotencyStorage =
    config.idempotency?.storage ??
    globalConfig?.idempotency?.storage ??
    createMemoryIdempotencyStorage();

  const idempotencyTtlMs: number =
    config.idempotency?.ttlMs ??
    globalConfig?.idempotency?.ttlMs ??
    86400000; // 24 hours

  // A cached response may only be replayed to its owning caller. The storage
  // port stays unchanged: caller-supplied keys are namespaced inside the
  // framework, never used to look up data belonging to another tenant/actor.
  // No tenancy is intentionally the legacy single-tenant raw-key behavior.
  const scopedIdempotencyKey = async (c: Context<{ Bindings: Env }>, rawKey: string): Promise<string> => {
    if (!globalConfig?.tenancy) return rawKey;

    const appContext = (globalConfig.getContext ? await globalConfig.getContext(c) : {}) as AppContext;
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

    // Reuse the existing appContext/auth actor convention. Tenant-only apps
    // stay supported; an anonymous system tenant still owns one cache scope.
    const actorId = await resolveActorId(c, appContext);
    const tenantIds = (tenancy.isBypassed
      ? []
      : (Array.isArray(tenantVal) ? tenantVal : [tenantVal]))
      .map(String)
      .sort();
    return `idemp:v1:${JSON.stringify({ ...(tenancy.isBypassed ? { bypass: true } : { tenants: tenantIds }), ...(actorId != null && actorId !== "" ? { actor: String(actorId) } : {}) })}:${rawKey}`;
  };

  if (isIdempotencyEnabled) {
    app.use("*", async (c, next) => {
      const method = c.req.method.toUpperCase();
      if (!["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        return await next();
      }

      const idempotencyKey =
        c.req.header("idempotency-key") || c.req.header("x-idempotency-key");
      if (!idempotencyKey || !idempotencyKey.trim()) {
        return await next();
      }

      const trimmedKey = idempotencyKey.trim();
      const storageKey = await scopedIdempotencyKey(c, trimmedKey);

      // Read raw body without consuming the request stream
      const rawBody = c.req.raw ? await c.req.raw.clone().text() : "";

      let reqPath = c.req.path;
      try {
        const url = new URL(c.req.url);
        if (url.search) reqPath += url.search;
      } catch {
        // fallback to c.req.path
      }

      const fingerprint = await computeFingerprint(method, reqPath, rawBody);

      // Check existing idempotency record
      const existing = await idempotencyStorage.get(storageKey);
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          throw new ApiError(
            422,
            "IDEMPOTENCY_KEY_MISMATCH",
            `Idempotency key '${trimmedKey}' was previously used with a different request payload.`
          );
        }

        if (existing.status === "in_flight") {
          c.header("Retry-After", "1");
          throw new ApiError(
            409,
            "IDEMPOTENCY_KEY_LOCKED",
            `A request with idempotency key '${trimmedKey}' is currently being processed.`,
            undefined,
            { "Retry-After": "1" }
          );
        }

        if (existing.status === "completed" && existing.response) {
          c.header("Idempotent-Replayed", "true");
          if (existing.response.headers) {
            for (const [k, v] of Object.entries(existing.response.headers)) {
              if (k.toLowerCase() !== "content-length") {
                c.header(k, v);
              }
            }
          }
          if (
            existing.response.body === null ||
            existing.response.body === undefined ||
            existing.response.body === ""
          ) {
            return c.body(null, existing.response.status as any);
          }
          return c.json(existing.response.body, existing.response.status as any);
        }
      }

      // Mark in_flight
      await idempotencyStorage.set(
        storageKey,
        {
          status: "in_flight",
          fingerprint,
          createdAt: Date.now(),
          expiresAt: Date.now() + idempotencyTtlMs,
        },
        idempotencyTtlMs
      );

      let nextThrew = false;
      try {
        await next();
      } catch (err) {
        nextThrew = true;
        await idempotencyStorage.delete?.(storageKey);
        throw err;
      }

      // If handler resulted in a 5xx error, release the lock so caller can retry
      if (c.res && c.res.status >= 500) {
        await idempotencyStorage.delete?.(storageKey);
        return;
      }

      // Cache successful or 4xx responses
      if (c.res && !nextThrew) {
        try {
          const resClone = c.res.clone();
          const resText = await resClone.text();
          let body: any;
          try {
            body = JSON.parse(resText);
          } catch {
            body = resText;
          }

          const headers: Record<string, string> = {};
          resClone.headers.forEach((val, key) => {
            if (
              !["content-length", "idempotent-replayed"].includes(
                key.toLowerCase()
              )
            ) {
              headers[key] = val;
            }
          });

          await idempotencyStorage.set(
            storageKey,
            {
              status: "completed",
              fingerprint,
              response: {
                status: c.res.status,
                headers,
                body,
              },
              createdAt: Date.now(),
              expiresAt: Date.now() + idempotencyTtlMs,
            },
            idempotencyTtlMs
          );
        } catch (saveErr) {
          globalConfig?.logger?.error?.(
            "Failed to cache idempotent response:",
            saveErr
          );
        }
      }
    });
  }


  const { getUserRoles, evaluateFieldRule, sanitizeWritePayload, checkAccess, enforceWorkflowMutation } =
    createPolicyEnforcer(globalConfig, config);
  const generateSeriesNumber = (
    data: any, appContext: any, tenancy: any, tx: any, localSeriesTracker?: Map<string, number>
  ): Promise<string> =>
    generateSeriesNumberImpl(config, globalConfig, data, appContext, tenancy, tx, localSeriesTracker);

  const { finalize } = createProjector(globalConfig, config, evaluateFieldRule);

  const getTimestampFields = () => getTimestampFieldsFor(config);

  const { resolveTenancyContext, buildConstraintConditions, buildRecordPredicate } =
    createTenancyResolver(globalConfig, config);

  const resolveWith = createWithResolver(config);



  const { emitEvent } = createEventPublisher(globalConfig, config, finalize);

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
    globalConfig, config, checkRateLimit, checkAccess, resolveTenancyContext, getAdapter
  );
  (app as any)[REALTIME_POLICY] = realtimeSubscription;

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
  if (methods.has("batch-update")) {
    app.patch("/batch-update", async (c) => batchUpdateResources({
      config, globalConfig, getAdapter, getContext,
      checkRateLimit, checkAccess, resolveTenancyContext, buildConstraintConditions,
      checkWorkflowParentLock, enforceWorkflowMutation, sanitizeWritePayload, getTimestampFields,
      runTransaction, shouldRecordOutboxEvent, createOutboxEntry, persistOutboxEntry,
      shouldAuditAction, resolveActorId, dispatchAudit, auditConfigObj,
      auditExcludeFields, auditMaskFields, auditMaskString, emitEvent, invalidateCache,
    }, c));
  }

  if (methods.has("batch-update") || methods.has("update")) {
    app.post("/batch-toggle", async (c) => batchToggleResources({
      config, getAdapter, getContext,
      checkRateLimit, checkAccess, resolveTenancyContext, buildRecordPredicate,
      checkWorkflowParentLock, enforceWorkflowMutation, sanitizeWritePayload, getTimestampFields,
      runTransaction, invalidateCache,
    }, c));
  }
  if (methods.has("batch-delete")) {
    app.post("/batch-delete", async (c) => batchDeleteResources({
      config, globalConfig, getAdapter, getContext,
      checkRateLimit, checkAccess, resolveTenancyContext, buildConstraintConditions,
      checkWorkflowParentLock, enforceWorkflowMutation, runTransaction,
      shouldRecordOutboxEvent, createOutboxEntry, persistOutboxEntry,
      shouldAuditAction, resolveActorId, dispatchAudit, emitEvent, invalidateCache,
    }, c));
  }


function buildDateBucketSql(
  dialect: "postgresql" | "mysql" | "sqlite",
  sqlTag: any,
  column: any,
  interval: "year" | "month" | "day" | "week" | "hour"
) {
  if (dialect === "postgresql") {
    switch (interval) {
      case "year":
        return sqlTag`to_char(${column}, 'YYYY')`;
      case "month":
        return sqlTag`to_char(${column}, 'YYYY-MM')`;
      case "day":
        return sqlTag`to_char(${column}, 'YYYY-MM-DD')`;
      case "week":
        return sqlTag`to_char(${column}, 'IYYY-IW')`;
      case "hour":
        return sqlTag`to_char(${column}, 'YYYY-MM-DD HH24:00')`;
    }
  } else if (dialect === "mysql") {
    switch (interval) {
      case "year":
        return sqlTag`DATE_FORMAT(${column}, '%Y')`;
      case "month":
        return sqlTag`DATE_FORMAT(${column}, '%Y-%m')`;
      case "day":
        return sqlTag`DATE_FORMAT(${column}, '%Y-%m-%d')`;
      case "week":
        return sqlTag`DATE_FORMAT(${column}, '%Y-u%u')`;
      case "hour":
        return sqlTag`DATE_FORMAT(${column}, '%Y-%m-%d %H:00')`;
    }
  } else {
    // sqlite
    switch (interval) {
      case "year":
        return sqlTag`strftime('%Y', ${column})`;
      case "month":
        return sqlTag`strftime('%Y-%m', ${column})`;
      case "day":
        return sqlTag`strftime('%Y-%m-%d', ${column})`;
      case "week":
        return sqlTag`strftime('%Y-W%W', ${column})`;
      case "hour":
        return sqlTag`strftime('%Y-%m-%d %H:00', ${column})`;
    }
  }
}

  const isAggregateEnabled = methods.has("aggregate") || Boolean(config.aggregate);
  if (isAggregateEnabled) {
    const handleAggregate = (c: any) => aggregateResources({
      config, globalConfig, getAdapter, getContext,
      checkRateLimit, checkAccess, resolveTenancyContext, getCacheKey, getTimestampFields,
    }, c);

    app.get("/aggregate", handleAggregate);
    app.get("/stats", handleAggregate);
  }

  // Realtime Resource Event Stream (SSE)
  mountRealtimeEvents(app, globalConfig, config, realtimeSubscription);

  // Hierarchical Multi-Company Master Data Synchronization (Issue #137)
  const isSyncDownstreamEnabled =
    Boolean(globalConfig?.tenancy?.hierarchy) ||
    Boolean(
      typeof config.tenancy === "object" &&
      (config.tenancy.allowDownstreamSync !== false || config.tenancy.inheritFromParent || config.tenancy.masterData)
    );

  if (isSyncDownstreamEnabled) {
    app.post("/sync-downstream", async (c) => syncDownstreamResource({
      config, globalConfig, getAdapter, getContext,
      checkRateLimit, checkAccess, resolveTenancyContext, runTransaction, emitEvent,
    }, c));
  }

  if (methods.has("detail")) {
    app.get("/:id", async (c) => detailResource({
      config, globalConfig, getAdapter, getContext,
      checkRateLimit, checkAccess, resolveTenancyContext, getCacheKey, resolveWith, finalize, versionControl,
    }, c, c.req.param("id")!));
  }

  if (config.slugs) {
    for (const slugField of config.slugs) {
      app.get(`/${slugField}/:value`, async (c) => slugResource({
        config, globalConfig, getAdapter, getContext,
        checkRateLimit, checkAccess, resolveTenancyContext, getCacheKey, resolveWith, finalize, versionControl,
      }, c, slugField, c.req.param("value")));
    }
  }
  if (methods.has("create")) {
    app.post("/", async (c) => createResource({
      config, globalConfig, getAdapter, getContext,
      checkRateLimit, checkAccess, resolveTenancyContext, buildRecordPredicate, processUploads,
      sanitizeWritePayload, runWriteValidation, generateSeriesNumber, getTimestampFields,
      shouldRecordOutboxEvent, createOutboxEntry, persistOutboxEntry, getOutboxFeatures,
      shouldAuditAction, resolveActorId, dispatchAudit, auditConfigObj,
      auditExcludeFields, auditMaskFields, auditMaskString,
      resolveStrategy, runTransaction, emitEvent, invalidateCache, finalize, resolveWith,
    }, c));
  }

  if (methods.has("update")) {
    const handleUpdate = async (c: Context<{ Bindings: Env }>) => updateResource({
      config, globalConfig, getAdapter, getUserRoles, getContext,
      checkRateLimit, checkAccess, resolveTenancyContext, buildRecordPredicate, checkWorkflowParentLock,
      sanitizeWritePayload, runWriteValidation, processUploads, getTimestampFields,
      resolveStrategy, runTransaction, shouldRecordOutboxEvent, createOutboxEntry, persistOutboxEntry,
      shouldAuditAction, resolveActorId, dispatchAudit, auditConfigObj,
      auditExcludeFields, auditMaskFields, auditMaskString,
      versionControl, emitEvent, invalidateCache, finalize, resolveWith,
    }, c);

    app.patch("/:id", handleUpdate);
    app.put("/:id", handleUpdate);
    app.post("/:id/toggle/:field", async (c) => toggleResource({
      config, getAdapter, getContext,
      checkRateLimit, checkAccess, resolveTenancyContext, buildRecordPredicate,
      checkWorkflowParentLock, enforceWorkflowMutation, sanitizeWritePayload, getTimestampFields,
      runTransaction, invalidateCache, finalize,
    }, c));
  }

  if (methods.has("delete")) {
    app.delete("/:id", async (c) => deleteResource({
      config, getAdapter, getContext,
      checkRateLimit, checkAccess, resolveTenancyContext, buildRecordPredicate, runTransaction,
      shouldRecordOutboxEvent, createOutboxEntry, persistOutboxEntry,
      shouldAuditAction, resolveActorId, dispatchAudit, auditConfigObj,
      auditExcludeFields, auditMaskFields, auditMaskString,
      versionControl, checkWorkflowParentLock, emitEvent, invalidateCache,
    }, c));
  }

  // Import Engine
  mountImportRoutes(app, {
    config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, buildConstraintConditions, runTransaction,
    sanitizeWritePayload, emitEvent, generateSeriesNumber, getTimestampFields,
    invalidateCache, occFailedError, resolveStrategy, syncRelations,
    validateWith, versionControl, methods,
  });
  // Custom Actions
  mountCustomActions(app, { config, globalConfig, getAdapter, checkRateLimit });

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

    // Use the framework logger for unexpected errors
    globalConfig?.logger?.error("Internal Error:", err);

    return c.json({ success: false, error: { code: "INTERNAL_ERROR", message: "Internal Server Error", debug: err.message } }, 500);
  });

  (app as any)[RESOURCE_CONFIG] = config;
  return app as any as ResourceApp<Env, TSelect, TInsert>;;
}
