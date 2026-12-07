import { Hono, Context } from "hono";
import { ResourceConfig, AppConfig, IdempotencyStorage, EventBusSubscriptionFilter } from "../types.js";
import {
  occFailedError,
} from "../utils/occ.js";
import { ApiError, errorBody, ValidationError } from "../utils/errors.js";
import { createMemoryIdempotencyStorage, computeFingerprint } from "../utils/idempotency.js";
import { createMemoryRateLimitStore } from "../utils/rate-limit.js";
import { createServicePolicies } from "../infra/services.js";
import { generateOpenApiSpec, renderScalarDocsHtml } from "../utils/openapi.js";
import { createEventBus } from "../realtime/event-bus.js";
import type { Feature } from "@honocube/contracts";
import {
  syncVirtualTableRecord,
} from "../search/engine.js";
import { ApiOptions, OpenApiDocsConfig, ResourceApp, ApiApp, ExtractVersion, InferSelect, InferInsert } from "../types.js";
import { DatabaseStrategy } from "../adapters/base.js";
import {
  resolveValidators,
  validateWith,
} from "./validation.js";
import { parseLimit } from "../kernel/pagination.js";
import { isDefaultNotFound } from "../kernel/guards.js";
import { realtimeStreamResponse } from "../events/stream.js";
import { createRealtimePolicy } from "../http/realtime.js";
import { createAuditSeams } from "../extensions/audit.js";
import { createTenancyResolver } from "../tenancy/index.js";
import { createAdapterResolver, createStrategyResolver, createTransactionRunner, DEFAULT_STRATEGY as DEFAULT_STRATEGY_IMPL } from "../data/execution.js";
import { createPolicyEnforcer } from "../policy/index.js";
import { createEventPublisher } from "../events/publisher.js";
import { getTimestampFieldsFor } from "../kernel/timestamps.js";
import { createWithResolver } from "../kernel/with-resolver.js";
import { listResources } from "../kernel/list.js";
import { detailResource, slugResource } from "../kernel/detail.js";
import { deleteResource } from "../kernel/delete.js";
import { batchDeleteResources } from "../kernel/batch-delete.js";
import { batchUpdateResources } from "../kernel/batch-update.js";
import { batchToggleResources } from "../kernel/batch-toggle.js";
import { toggleResource } from "../kernel/toggle.js";
import { createResource } from "../kernel/create.js";
import { updateResource } from "../kernel/update.js";
import { aggregateResources } from "../kernel/aggregate.js";
import { generateSeriesNumber as generateSeriesNumberImpl } from "../kernel/naming-series.js";
import { createUploadProcessor } from "../kernel/uploads.js";
import { createProjector } from "../kernel/projection.js";
import { syncRelations } from "../kernel/relations.js";

/**
 * The execution strategy used when the application does not ask for one.
 *
 * This is the single source of truth for the default — `createApp` and every
 * strategy-reading call site read it from here.
 */
export const DEFAULT_STRATEGY: DatabaseStrategy = DEFAULT_STRATEGY_IMPL;

/**
 * Whether a value is something the framework recurses into.
 *
 * `finalize` and `processUploads` both walk nested values, and both have to
 * skip the values that are not containers. A string, a number or a boolean
 * would otherwise be spread into an object — a string into its characters —
 * which is nonsense output rather than the value the caller sent.
 */

/**
 * Creates the resource framework with global configuration.
 */
export const RESOURCE_CONFIG = Symbol.for("honocube.resource_config");
export const API_CONFIG = Symbol.for("honocube.api_config");
const REALTIME_POLICY = Symbol();

export function createApp<Env extends Record<string, unknown> = Record<string, unknown>, AppContext = any>(
  globalConfig: AppConfig<Env, AppContext>
) {
  // Copy the config so the caller's object is never mutated. The defaults are
  // applied to the copy, not written back into the object the caller holds.
  const appConfig: AppConfig<Env, AppContext> = { ...globalConfig };

  if (appConfig.rateLimit && !appConfig.rateLimit.store) {
    appConfig.rateLimit = {
      ...appConfig.rateLimit,
      store: createMemoryRateLimitStore(),
    };
  }

  if (appConfig.idempotency && !appConfig.idempotency.storage) {
    appConfig.idempotency = {
      ...appConfig.idempotency,
      storage: createMemoryIdempotencyStorage(),
    };
  }

  // Set default strategy to batch if not provided
  if (!appConfig.strategy) {
    appConfig.strategy = DEFAULT_STRATEGY;
  }

  // Setup default logger if none provided
  if (!appConfig.logger) {
    appConfig.logger = {
      info: (msg, ...meta) => console.log(`[HonoCube INFO] ${msg}`, ...meta),
      warn: (msg, ...meta) => console.warn(`[HonoCube WARN] ${msg}`, ...meta),
      error: (msg, err, ...meta) => console.error(`[HonoCube ERROR] ${msg}`, err, ...meta),
      debug: (msg, ...meta) => console.debug(`[HonoCube DEBUG] ${msg}`, ...meta),
    };
  }

  // HTTP SSE is opt-in. A consumer-supplied bus remains an explicit opt-in.
  if (appConfig.realtime === true ||
      (typeof appConfig.realtime === "object" && appConfig.realtime.enabled === true)) {
    appConfig.eventBus ??= createEventBus();
  }

  return {
    eventBus: appConfig.eventBus!,

    defineResource: <
      TTable,
      TSelect = InferSelect<TTable>,
      TInsert = InferInsert<TTable>
    >(
      config: ResourceConfig<TTable, TSelect, TInsert, Env, AppContext>
    ) => defineResource<TTable, TSelect, TInsert, Env, AppContext>(config, appConfig),

    defineApi: <
      TResources extends Record<string, Hono<any, any, any>>,
      V extends string | ApiOptions | undefined = undefined
    >(
      resources: TResources,
      versionOrOptions?: V
    ) => {
      let finalOpts = versionOrOptions;
      if (typeof versionOrOptions === "object" && versionOrOptions !== null) {
        finalOpts = { ...(versionOrOptions as any) };
        if (!(finalOpts as any).eventBus && appConfig.eventBus) {
          (finalOpts as any).eventBus = appConfig.eventBus;
        }
        if (!(finalOpts as any).features && appConfig.features) {
          (finalOpts as any).features = appConfig.features;
        }
      } else if (!versionOrOptions) {
        finalOpts = {
          eventBus: appConfig.eventBus,
          features: appConfig.features,
        } as any as V;
      }
      return defineApi<Env, TResources, V>(resources, finalOpts, appConfig);
    }
  };
}

export function defineResource<
  TTable, 
  TSelect = InferSelect<TTable>, 
  TInsert = InferInsert<TTable>, 
  Env extends Record<string, unknown> = Record<string, unknown>,
  AppContext = any
>(
  config: ResourceConfig<TTable, TSelect, TInsert, Env, AppContext>,
  globalConfig?: AppConfig<Env, AppContext>
): ResourceApp<Env, TSelect, TInsert> {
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

    if (globalConfig) {
      const registeredLocks = ((globalConfig as any)._workflowLocks ?? []).filter(
        (l: any) => l.childTable === config.table
      );
      for (const pLock of registeredLocks) {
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
    }
  };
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
      config, globalConfig, getAdapter,
      getContext: async (ctx: any) => (globalConfig?.getContext ? await globalConfig.getContext(ctx) : {}),
      checkRateLimit, checkAccess, resolveTenancyContext, getCacheKey, resolveWith, finalize,
    }, c));
  }

  const runTransaction = createTransactionRunner(getAdapter, resolveStrategy);
  if (methods.has("batch-update")) {
    app.patch("/batch-update", async (c) => batchUpdateResources({
      config, globalConfig, getAdapter,
      getContext: async (ctx: any) => (globalConfig?.getContext ? await globalConfig.getContext(ctx) : {}),
      checkRateLimit, checkAccess, resolveTenancyContext, buildConstraintConditions,
      checkWorkflowParentLock, enforceWorkflowMutation, sanitizeWritePayload, getTimestampFields,
      runTransaction, shouldRecordOutboxEvent, createOutboxEntry, persistOutboxEntry,
      shouldAuditAction, resolveActorId, dispatchAudit, auditConfigObj,
      auditExcludeFields, auditMaskFields, auditMaskString, emitEvent, invalidateCache,
    }, c));
  }

  if (methods.has("batch-update") || methods.has("update")) {
    app.post("/batch-toggle", async (c) => batchToggleResources({
      config, getAdapter,
      getContext: async (ctx: any) => (globalConfig?.getContext ? await globalConfig.getContext(ctx) : {}),
      checkRateLimit, checkAccess, resolveTenancyContext, buildRecordPredicate,
      checkWorkflowParentLock, enforceWorkflowMutation, sanitizeWritePayload, getTimestampFields,
      runTransaction, invalidateCache,
    }, c));
  }

  if (methods.has("batch-delete")) {
    app.post("/batch-delete", async (c) => batchDeleteResources({
      config, globalConfig, getAdapter,
      getContext: async (ctx: any) => (globalConfig?.getContext ? await globalConfig.getContext(ctx) : {}),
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
      config, globalConfig, getAdapter,
      getContext: async (ctx: any) => (globalConfig?.getContext ? await globalConfig.getContext(ctx) : {}),
      checkRateLimit, checkAccess, resolveTenancyContext, getCacheKey, getTimestampFields,
    }, c);

    app.get("/aggregate", handleAggregate);
    app.get("/stats", handleAggregate);
  }

  // Realtime Resource Event Stream (SSE)
  const isRealtimeEnabled =
    config.realtime !== false &&
    (typeof config.realtime === "object" ? config.realtime.enabled !== false : true) &&
    globalConfig?.realtime !== false;

  if (isRealtimeEnabled && globalConfig?.eventBus) {
    app.get("/events", async (c) => {
      const filter = await realtimeSubscription(c);
      if (!filter) return c.res;
      const keepAliveMs =
        (typeof globalConfig.realtime === "object" && globalConfig.realtime.keepAliveIntervalMs) || 15000;
      return realtimeStreamResponse(c, (send) => globalConfig.eventBus!.subscribe(filter, send), keepAliveMs);
    });
  }

  // Hierarchical Multi-Company Master Data Synchronization (Issue #137)
  const isSyncDownstreamEnabled =
    Boolean(globalConfig?.tenancy?.hierarchy) ||
    Boolean(
      typeof config.tenancy === "object" &&
      (config.tenancy.allowDownstreamSync !== false || config.tenancy.inheritFromParent || config.tenancy.masterData)
    );

  if (isSyncDownstreamEnabled) {
    app.post("/sync-downstream", async (c) => {
      const adapter = getAdapter(c);
      const appContext = (globalConfig?.getContext ? await globalConfig.getContext(c) : {}) as AppContext;
      await checkRateLimit(c, appContext);
      await checkAccess(appContext, "update");

      const tenancy = await resolveTenancyContext(c, appContext, adapter);
      if (!tenancy.isTenancyActive || !tenancy.tenantVal || Array.isArray(tenancy.tenantVal)) {
        throw new ApiError(400, "INVALID_TENANT", "A single active source tenant is required to synchronize downstream.");
      }

      const body = await c.req.json().catch(() => ({}));
      const {
        recordIds,
        targetTenantIds,
        strategy = "overwrite",
        matchField = "code",
      } = body as {
        recordIds?: (string | number)[];
        targetTenantIds: (string | number)[];
        strategy?: "overwrite" | "skip" | "clone";
        matchField?: string;
      };

      if (!targetTenantIds || !Array.isArray(targetTenantIds) || targetTenantIds.length === 0) {
        throw new ApiError(400, "VALIDATION_ERROR", "Field 'targetTenantIds' array is required.");
      }

      // If hierarchy subsidiary resolver is configured, validate target tenants
      if (globalConfig?.tenancy?.hierarchy?.getSubsidiaryIds) {
        const allowedSubs = await globalConfig.tenancy.hierarchy.getSubsidiaryIds(tenancy.tenantVal, c, appContext);
        const allowedSubStrings = new Set(allowedSubs.map(String));
        for (const tid of targetTenantIds) {
          if (!allowedSubStrings.has(String(tid))) {
            throw new ApiError(403, "FORBIDDEN", `Target tenant '${tid}' is not a subsidiary of company '${tenancy.tenantVal}'.`);
          }
        }
      }

      // 1. Fetch source records belonging strictly to current parent tenant
      const cols = adapter.getColumns(config.table as any) as any;
      const ops = adapter.getOperators();
      const tenantCol = cols[tenancy.tenantField];

      const sourceConditions: any[] = [ops.eq(tenantCol, tenancy.tenantVal)];
      if (recordIds && recordIds.length > 0) {
        sourceConditions.push(ops.inArray(cols.id, recordIds));
      }

      const sourceRecords: any[] = await adapter.findMany(config.table, {
        where: () => ops.and(...sourceConditions),
      });

      if (sourceRecords.length === 0) {
        return c.json({
          success: true,
          total: 0,
          created: 0,
          updated: 0,
          skipped: 0,
          targetTenantIds,
        });
      }

      let createdCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;

      // 2. Execute synchronization across target subsidiary tenants
      const matchCol = cols[matchField] ? matchField : (cols.name ? "name" : (cols.slug ? "slug" : "id"));

      await runTransaction(c, async (tx) => {
        for (const targetId of targetTenantIds) {
          for (const src of sourceRecords) {
            // Check for existing record in target tenant by matchCol
            let existing: any = null;
            if (cols[matchCol] && src[matchCol] !== undefined && src[matchCol] !== null) {
              existing = await tx.findFirst(config.table, {
                where: () => ops.and(
                  ops.eq(tenantCol, targetId),
                  ops.eq(cols[matchCol], src[matchCol])
                ),
              });
            }

            if (existing) {
              if (strategy === "skip") {
                skippedCount++;
                continue;
              }
              if (strategy === "overwrite") {
                const updatePayload: Record<string, any> = { ...src };
                delete updatePayload.id;
                delete updatePayload.createdAt;
                delete updatePayload.updatedAt;
                updatePayload[tenancy.tenantField] = targetId;

                await tx.update(
                  config.table,
                  ops.and(
                    ops.eq(cols.id, existing.id),
                    ops.eq(tenantCol, targetId)
                  ),
                  updatePayload as any
                );
                updatedCount++;
                continue;
              }
            }

            // Create new record in target tenant
            const insertPayload: Record<string, any> = { ...src };
            delete insertPayload.id;
            delete insertPayload.createdAt;
            delete insertPayload.updatedAt;
            insertPayload[tenancy.tenantField] = targetId;

            await tx.insert(config.table, insertPayload as any);
            createdCount++;
          }
        }
      });

      await emitEvent(appContext, "sync-downstream" as any, {
        sourceTenantId: tenancy.tenantVal,
        targetTenantIds,
        total: sourceRecords.length,
        created: createdCount,
        updated: updatedCount,
        skipped: skippedCount,
      }, undefined, tenancy, c);

      return c.json({
        success: true,
        total: sourceRecords.length,
        created: createdCount,
        updated: updatedCount,
        skipped: skippedCount,
        targetTenantIds,
      });
    });
  }

  if (methods.has("detail")) {
    app.get("/:id", async (c) => detailResource({
      config, globalConfig, getAdapter,
      getContext: async (ctx: any) => (globalConfig?.getContext ? await globalConfig.getContext(ctx) : {}),
      checkRateLimit, checkAccess, resolveTenancyContext, getCacheKey, resolveWith, finalize, versionControl,
    }, c, c.req.param("id")!));
  }

  if (config.slugs) {
    for (const slugField of config.slugs) {
      app.get(`/${slugField}/:value`, async (c) => slugResource({
        config, globalConfig, getAdapter,
        getContext: async (ctx: any) => (globalConfig?.getContext ? await globalConfig.getContext(ctx) : {}),
        checkRateLimit, checkAccess, resolveTenancyContext, getCacheKey, resolveWith, finalize, versionControl,
      }, c, slugField, c.req.param("value")));
    }
  }
  if (methods.has("create")) {
    app.post("/", async (c) => createResource({
      config, globalConfig, getAdapter,
      getContext: async (ctx: any) => (globalConfig?.getContext ? await globalConfig.getContext(ctx) : {}),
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
      config, globalConfig, getAdapter, getUserRoles,
      getContext: async (ctx: any) => (globalConfig?.getContext ? await globalConfig.getContext(ctx) : {}),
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
      config, getAdapter,
      getContext: async (ctx: any) => (globalConfig?.getContext ? await globalConfig.getContext(ctx) : {}),
      checkRateLimit, checkAccess, resolveTenancyContext, buildRecordPredicate,
      checkWorkflowParentLock, enforceWorkflowMutation, sanitizeWritePayload, getTimestampFields,
      runTransaction, invalidateCache, finalize,
    }, c));
  }

  if (methods.has("delete")) {
    app.delete("/:id", async (c) => deleteResource({
      config, getAdapter,
      getContext: async (ctx: any) => (globalConfig?.getContext ? await globalConfig.getContext(ctx) : {}),
      checkRateLimit, checkAccess, resolveTenancyContext, buildRecordPredicate, runTransaction,
      shouldRecordOutboxEvent, createOutboxEntry, persistOutboxEntry,
      shouldAuditAction, resolveActorId, dispatchAudit, auditConfigObj,
      auditExcludeFields, auditMaskFields, auditMaskString,
      versionControl, checkWorkflowParentLock, emitEvent, invalidateCache,
    }, c));
  }

  // Import Engine
  if (config.import && (methods.has("import-preview") || methods.has("import-execute") || methods.has("import-template"))) {
    // Import execution lives in @honocube/import (RFC 0003 Phase 3.7): the
    // kernel keeps only these thin routes and hands the feature everything
    // kernel-owned (adapters, transactions, tenancy, search sync).
    const findImportFeature = (): Feature | undefined => {
      const all = new Set<Feature>([
        ...((globalConfig?.features as Feature[] | undefined) ?? []),
        ...(((config as any).features as Feature[] | undefined) ?? []),
      ]);
      for (const f of all) {
        if (typeof f.importExecutor === "function") return f;
      }
      return undefined;
    };

    const importCtx = (c: any, isPreview: boolean) => ({
      c,
      isPreview,
      config,
      getAdapter,
      getContext: async (cc: any) =>
        (globalConfig?.getContext ? await globalConfig.getContext(cc) : {}) as any,
      checkRateLimit: (cc: any, appContext: any) => checkRateLimit(cc, appContext),
      checkAccess,
      resolveTenancy: (cc: any, appContext: any, adapter: any) =>
        resolveTenancyContext(cc, appContext, adapter),
      runTransaction: (cc: any, fn: any) => runTransaction(cc, fn),
      sanitizeWritePayload,
      resolveValidators,
      buildConstraintConditions,
      emitEvent,
      generateSeriesNumber,
      getTimestampFields,
      invalidateCache,
      occFailedError,
      resolveStrategy,
      syncRelations,
      validateWith,
      versionControl,
      syncSearch: async (action: any, record: any, tx: any) => {
        if (config.search?.virtualTable?.sync === "hooks") {
          await syncVirtualTableRecord(
            action,
            record,
            config.search.virtualTable,
            (config.search.fields || []) as string[],
            tx
          );
        }
      },
      ApiError,
    });

    const handleImport = async (c: any, isPreview: boolean) => {
      const feature = findImportFeature();
      if (!feature?.importExecutor) {
        throw new ApiError(
          501,
          "NO_IMPORT_EXECUTOR",
          "Import requires an import feature (e.g. createImportFeature from @honocube/import)."
        );
      }
      return feature.importExecutor(importCtx(c, isPreview) as any);
    };

    if (methods.has("import-preview")) {
      app.post("/import/preview", (c) => handleImport(c, true));
    }
    if (methods.has("import-execute")) {
      app.post("/import/execute", (c) => handleImport(c, false));
    }
    if (methods.has("import-preview") || methods.has("import-execute") || methods.has("import-template")) {
      app.get("/import/template", async (c) => {
        const feature = findImportFeature();
        if (!feature?.importTemplate) {
          throw new ApiError(
            501,
            "NO_IMPORT_EXECUTOR",
            "Import templates require an import feature (e.g. createImportFeature from @honocube/import)."
          );
        }
        const result = await feature.importTemplate({
          c,
          config,
          format: c.req.query("format") || "csv",
          withSample: c.req.query("sample") !== "false",
          getAdapter,
          getContext: async (cc: any) =>
            (globalConfig?.getContext ? await globalConfig.getContext(cc) : {}) as any,
          checkRateLimit: (cc: any, appContext: any) => checkRateLimit(cc, appContext),
          checkAccess,
          getTimestampFields,
          versionControl,
          methods,
          ApiError,
        } as any);

        if (result?.kind === "json") {
          return c.json({ fields: result.fields, sample: result.sample });
        }
        return c.text(result.csv, 200, {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${result.filename}"`,
        });
      });
    }
  }
  // Custom Actions
  if (config.actions) {
    for (const action of config.actions) {
      app[action.method](action.path, async (c) => {
        // Resolve the adapter early, so a missing one is reported before any
        // work is done.
        getAdapter(c);
      const appContext = (globalConfig?.getContext ? await globalConfig.getContext(c) : {}) as AppContext;
        await checkRateLimit(c, appContext);
        let validatedData = undefined;

        if (action.validator) {
          const body = await c.req.json();
          validatedData = await validateWith(action.validator, body);
        }

        const result = await action.handler(c, appContext, validatedData);
        return c.json({ success: true, data: result });
      });
    }
  }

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
  return app as any as ResourceApp<Env, TSelect, TInsert>;
}

export function defineApi<
  Env extends Record<string, unknown> = Record<string, unknown>,
  TResources extends Record<string, Hono<any, any, any>> = Record<string, Hono<any, any, any>>,
  V extends string | ApiOptions | undefined = undefined
>(
  resources: TResources,
  versionOrOptions?: V,
  globalConfig?: AppConfig<Env, any>
): ApiApp<Env, TResources, ExtractVersion<V>> {
  const globalMiddleware = [...(globalConfig?.middleware ?? [])];
  const contextSetter = async (c: Context, next: () => Promise<void>) => {
    if (globalConfig?.getContext && (c as any).get?.("appContext") === undefined) {
      (c as any).set("appContext", await globalConfig.getContext(c));
    }
    await next();
  };

  let version: string | undefined;
  let docsConfig: OpenApiDocsConfig | undefined;

  if (typeof versionOrOptions === "string") {
    version = versionOrOptions;
  } else if (versionOrOptions && typeof versionOrOptions === "object") {
    version = versionOrOptions.version;
    if (typeof versionOrOptions.docs === "object") {
      docsConfig = { enabled: true, ...versionOrOptions.docs };
    } else if (versionOrOptions.docs === true) {
      docsConfig = { enabled: true };
    }
  }

  const api = new Hono<{ Bindings: Env }>();
  
  for (const [path, resourceApp] of Object.entries(resources)) {
    api.route(`/${path}`, resourceApp);
  }

  // OpenAPI & Scalar Documentation Engine (Lazy Evaluation)
  if (docsConfig && docsConfig.enabled !== false) {
    const docsPath = (docsConfig.path || "/docs").replace(/\/+$/, "");
    const specPath = (docsConfig.specPath || "/openapi.json").replace(/\/+$/, "");

    let cachedSpec: Record<string, any> | null = null;
    const getSpec = () => {
      if (!cachedSpec) {
        cachedSpec = generateOpenApiSpec(resources, {
          title: docsConfig?.title || "HonoCube API",
          version: docsConfig?.version || version || "2.0.2",
          description: docsConfig?.description,
          include: docsConfig?.include,
        });
      }
      return cachedSpec;
    };

    // Global docs routes run the same app middleware and context resolution
    // as resources, so schema discovery is not left unprotected.
    api.use(specPath, ...globalMiddleware, contextSetter);
    api.use(docsPath, ...globalMiddleware, contextSetter);

    // Serve raw OpenAPI 3.1 JSON spec
    api.get(specPath, (c) => {
      return c.json(getSpec());
    });

    // Serve interactive Scalar Documentation UI
    api.get(docsPath, (c) => {
      const fullSpecUrl = docsConfig?.specUrl || (version ? `/${version}${specPath}` : specPath);
      return c.html(renderScalarDocsHtml(fullSpecUrl, docsConfig?.title || "HonoCube API Documentation"));
    });
  }

  // Realtime Global Event Stream (SSE)
  const eventBus: any = (versionOrOptions as any)?.eventBus;
  if (eventBus) {
    (api as any).eventBus = eventBus;
    (api as any).broadcast = (event: any) => eventBus.publish(event);

    api.get("/events", async (c) => {
      const resourcesQuery = c.req.query("resources") || c.req.query("resource");
      const typesQuery = c.req.query("types") || c.req.query("type");
      if (c.req.query("tenantId") !== undefined) {
        return c.json(errorBody(new ApiError(400, "INVALID_TENANT_FILTER", "Event stream tenants are resolved by resource middleware, not query parameters.")), 400);
      }

      const resourcesFilter = resourcesQuery
        ? new Set(resourcesQuery.split(",").map((s: string) => s.trim()).filter(Boolean))
        : undefined;
      const typesFilter = typesQuery ? typesQuery.split(",").map((s: string) => s.trim()) : undefined;
      const systemRequest = resourcesFilter?.has("system") ?? false;
      const isPublicResource = (resourceApp: any) => {
        const config = resourceApp[RESOURCE_CONFIG];
        return config.tenancy === false || (typeof config.tenancy === "object" && config.tenancy.skip === true);
      };
      const selected = Object.entries(resources).filter(([path, resourceApp]) => {
        const config = (resourceApp as any)[RESOURCE_CONFIG];
        if (!config) return false;
        const enabled = config.realtime !== false &&
          (typeof config.realtime === "object" ? config.realtime.enabled !== false : true);
        return enabled && (!resourcesFilter || resourcesFilter.has(path) || resourcesFilter.has(config.name) ||
          (systemRequest && isPublicResource(resourceApp)));
      });
      if (selected.length === 0) {
        return c.json(errorBody(new ApiError(404, "NOT_FOUND", "No realtime-enabled resources match this event stream.")), 404);
      }

      const filters: EventBusSubscriptionFilter[] = [];
      const systemRequired = !selected.every(([, resourceApp]) => isPublicResource(resourceApp));
      for (const [, resourceApp] of selected) {
        const filter = await (resourceApp as any)[REALTIME_POLICY](c);
        if (!filter) return c.res;
        filters.push(filter);
      }

      // Custom system events inherit a resource boundary, never a client
      // header/query. Without configured tenancy the API is public by design.
      if (systemRequest && systemRequired) {
        const first = filters[0]!;
        if (!filters.every((filter) => JSON.stringify({ tenantId: filter.tenantId, tenantIds: filter.tenantIds }) ===
          JSON.stringify({ tenantId: first.tenantId, tenantIds: first.tenantIds }))) {
          return c.json(errorBody(new ApiError(403, "FORBIDDEN", "A custom system stream requires a shared authorized tenant scope.")), 403);
        }
      }

      return realtimeStreamResponse(c, (send) => {
        const deliver = (event: any) => {
          if (event.resource !== "system" || systemRequest) {
            if (!typesFilter || typesFilter.includes("*") || typesFilter.includes(event.type)) send(event);
          }
        };
        const subscriptions = filters.map((filter) => eventBus.subscribe(filter, deliver));
        if (systemRequest) {
          subscriptions.push(eventBus.subscribe({ ...filters[0]!, resource: "system" }, deliver));
        }
        return () => subscriptions.forEach((unsubscribe) => unsubscribe());
      });
    });
  }

  // Shared guard for framework-admin routes: every admin route runs the
  // feature's `authorize` hook when one is configured (RFC 0003 Phase 1.9).
  const adminGuard = (
    featureConfig:
      | { authorize?: (c: any, appContext: any) => boolean | Promise<boolean> }
      | undefined,
    label: string
  ) => {
    return async (c: Context, next: () => Promise<void>): Promise<Response | void> => {
      if (featureConfig?.authorize) {
        const appContext = (c as any).get?.("appContext") || {};
        const ok = await featureConfig.authorize(c, appContext);
        if (!ok) {
          return c.json({ error: `Unauthorized to manage ${label}.` }, 403);
        }
      }
      await next();
    };
  };

  // Feature mount seam (RFC 0003 Phase 3): optional packages register their
  // routes and sinks here. Nothing is mounted unless a feature is passed
  // (createApp forwards `features` through its defineApi options).
  const features: Feature[] = (versionOrOptions as any)?.features ?? [];
  // Feature routes receive the same global middleware and request context as
  // resource routes. The wrapper prepends them to each route a feature
  // registers, without touching resource sub-apps (which already run it).
  const guardedApp: any = Object.create(api);
  for (const method of ["get", "post", "put", "patch", "delete", "all"]) {
    const original = (api as any)[method].bind(api);
    guardedApp[method] = (path: any, ...handlers: any[]) => {
      if (typeof path === "string" && handlers.length > 0) {
        return original(path, ...globalMiddleware, contextSetter, ...handlers);
      }
      return original(path, ...handlers);
    };
  }
  const originalOn = (api as any).on.bind(api);
  guardedApp.on = (method: any, path: any, ...handlers: any[]) => {
    if (handlers.length > 0) {
      return originalOn(method, path, ...globalMiddleware, contextSetter, ...handlers);
    }
    return originalOn(method, path, ...handlers);
  };

  for (const feature of features) {
    feature.register({
      app: guardedApp,
      eventBus,
      resources: resources as Record<string, any>,
    });
  }
  if (features.length > 0) {
    // Make the sinks visible to resources built standalone (the same
    // call-time config lookup the old audit manager used).
    for (const resourceApp of Object.values(resources)) {
      const resConfig = (resourceApp as any)[RESOURCE_CONFIG];
      if (resConfig) {
        (resConfig as any).features = [
          ...(((resConfig as any).features as Feature[] | undefined) ?? []),
          ...features,
        ];
      }
    }
  }

  const apiConfig = { resources, version };

  if (version) {
    const versionedApi = new Hono<{ Bindings: Env }>();
    versionedApi.route(`/${version}`, api);
    (versionedApi as any)[API_CONFIG] = apiConfig;
    if (eventBus) {
      (versionedApi as any).eventBus = eventBus;
      (versionedApi as any).broadcast = (api as any).broadcast;
    }
    return versionedApi as any;
  }
  
  (api as any)[API_CONFIG] = apiConfig;
  return api as any;
}
