import { Hono, Context } from "hono";
import type { Plugin } from "@honocube/contracts";
import type { ApiOptions, OpenApiDocsConfig, AppConfig, ExtractVersion, ApiApp, EventBusSubscriptionFilter } from "../types.js";
import { generateOpenApiSpec, renderDocsHtml } from "../http/spec.js";
import { realtimeStreamResponse, DEFAULT_MAX_SUBSCRIBERS } from "../events/stream.js";
import { subscriberCapReached } from "../events/visibility.js";
import { resolveResourceMethods } from "../kernel/method-registry.js";
import { ApiError, errorBody } from "../utils/errors.js";
import { createPluginApp, registerPlugins } from "../plugin/index.js";
import { registerAfterCommit } from "../data/post-commit.js";
import { assertImportPluginInstalled } from "../kernel/import.js";
import { resolveAppContext } from "../policy/request-context.js";


/**
 * Builds the composed Hono API from resource sub-apps: docs/spec routes with
 * shared middleware, the guarded global realtime stream, and the optional
 * plugin mount seam. The resulting app also carries its internal resource/
 * API metadata for introspection.
 */
export function buildApi<
  Env extends Record<string, unknown> = Record<string, unknown>,
  TResources extends Record<string, Hono<any, any, any>> = Record<string, Hono<any, any, any>>,
  V extends string | ApiOptions | undefined = undefined
>(
  resources: TResources,
  versionOrOptions: V | undefined,
  globalConfig: AppConfig<Env, any> | undefined,
  configSymbols: {
    resourceConfig: symbol;
    apiConfig: symbol;
    realtimePolicy: symbol;
    recordAuthorizer: symbol;
    importService: symbol;
  }
): ApiApp<Env, TResources, ExtractVersion<V>> {
  const { resourceConfig: RESOURCE_CONFIG, apiConfig: API_CONFIG, realtimePolicy: REALTIME_POLICY, recordAuthorizer: RECORD_AUTHORIZER, importService: IMPORT_SERVICE } = configSymbols;
  const globalMiddleware = [...(globalConfig?.middleware ?? [])];
  const contextSetter = async (c: Context, next: () => Promise<void>) => {
    // One request-start snapshot, shared with resource handlers via the
    // memo on the Hono context (also published as `appContext`).
    await resolveAppContext(c, globalConfig);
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

    // Fail-closed: docs/spec are opt-in AND authenticated. Enabling docs
    // without an authorize hook (and without explicit public: true) serves
    // 403 — schema discovery is never open by default.
    const docsGuard = async (c: Context): Promise<Response | null> => {
      if (docsConfig?.public === true) return null;
      if (!docsConfig?.authorize) {
        return c.json(
          errorBody(new ApiError(403, "FORBIDDEN", "API documentation requires an authorize hook or explicit public: true in docs config.")),
          403
        );
      }
      const appContext = (c as any).get?.("appContext") ?? {};
      const ok = await docsConfig.authorize(c, appContext);
      return ok ? null : c.json(errorBody(ApiError.forbidden()), 403);
    };

    // Serve raw OpenAPI 3.1 JSON spec
    api.get(specPath, async (c) => {
      const denied = await docsGuard(c);
      if (denied) return denied;
      return c.json(getSpec());
    });

    // Serve documentation UI (self-contained unless scriptUrl self-hosts Scalar)
    api.get(docsPath, async (c) => {
      const denied = await docsGuard(c);
      if (denied) return denied;
      const fullSpecUrl = docsConfig?.specUrl || (version ? `/${version}${specPath}` : specPath);
      return c.html(renderDocsHtml(fullSpecUrl, docsConfig?.title || "HonoCube API Documentation", docsConfig?.scriptUrl));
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
        const methods = resolveResourceMethods(config.methods);
        const enabled = config.realtime !== false &&
          (typeof config.realtime === "object" ? config.realtime.enabled !== false : true) &&
          (methods.has("list") || methods.has("detail"));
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

      const globalRealtime = typeof globalConfig?.realtime === "object" ? globalConfig.realtime : {};
      const maxSubscribers = (globalRealtime as any).maxSubscribers ?? DEFAULT_MAX_SUBSCRIBERS;
      if (subscriberCapReached(eventBus, maxSubscribers)) {
        return c.json(errorBody(new ApiError(503, "TOO_MANY_SUBSCRIBERS", "Event stream subscriber limit reached.")), 503);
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
      }, (globalRealtime as any).keepAliveIntervalMs || 15000, {
        maxBufferedEvents: (globalRealtime as any).maxBufferedEvents,
        reauthIntervalMs: (globalRealtime as any).reauthIntervalMs,
        reauthorize: async () => {
          // Fresh snapshot on the first policy, shared by the rest:
          // revocation must land on live streams.
          let fresh = true;
          for (const [, resourceApp] of selected) {
            if (!(await (resourceApp as any)[REALTIME_POLICY](c, { fresh }))) return false;
            fresh = false;
          }
          return true;
        },
      });
    });
  }

  // Plugin mount seam (epic #384 phase 7): optional packages register
  // their routes and sinks here through a guarded plugin app — same global
  // middleware and request context as resource routes, plus the shared
  // fail-closed guard from each plugin's declared authorization. Nothing
  // is mounted unless a plugin is passed (createApp forwards `plugins`
  // through its defineApi options). Validation (unique names, apiVersion,
  // declared capabilities, route-prefix collisions) fails composition.
  const declaredPlugins: Plugin[] = [
    ...(((globalConfig as any)?.plugins as Plugin[] | undefined) ?? []),
    ...(((versionOrOptions as any)?.plugins as Plugin[] | undefined) ?? []),
  ];
  const resourceInfo = Object.fromEntries(
    Object.entries(resources).map(([path, resourceApp]) => [
      path,
      {
        name: (resourceApp as any)[RESOURCE_CONFIG]?.name ?? path,
        path,
        metadata:
          (resourceApp as any)[RESOURCE_CONFIG]?.metadata === true || undefined,
        authorizeRecord: (resourceApp as any)[RECORD_AUTHORIZER],
        fields: Object.keys((resourceApp as any)[RESOURCE_CONFIG]?.table ?? {}),
        importRows: (resourceApp as any)[IMPORT_SERVICE],
      },
    ])
  );
  const plugins = registerPlugins(declaredPlugins, (plugin) => ({
    app: createPluginApp(api, globalMiddleware, contextSetter, plugin),
    eventBus,
    resources: resourceInfo,
    // Fail-fast defaults (P0.6): declared runtime/state threaded so
    // plugin factories can refuse implicit memory stores at startup.
    runtime: (versionOrOptions as any)?.runtime ?? globalConfig?.runtime,
    state: (versionOrOptions as any)?.state ?? globalConfig?.state,
    afterCommit: (tx, handler) => registerAfterCommit(tx as any, handler),
  }));
  if (plugins.length > 0) {
    // Make the sinks visible to resources built standalone (the same
    // call-time config lookup the old audit manager used).
    for (const resourceApp of Object.values(resources)) {
      const resConfig = (resourceApp as any)[RESOURCE_CONFIG];
      if (resConfig) {
        (resConfig as any).plugins = [
          ...(((resConfig as any).plugins as Plugin[] | undefined) ?? []),
          ...plugins,
        ];
      }
    }
  }

  // Startup validation (epic #384 phase 6): "import" opted in without an
  // import plugin installed fails composition, not the first request.
  for (const resourceApp of Object.values(resources)) {
    const resConfig = (resourceApp as any)[RESOURCE_CONFIG];
    if (resConfig) assertImportPluginInstalled(resConfig, plugins);
  }

  // Metadata opted in without the metadata plugin (and its explicit
  // per-resource value store) fails composition the same way — never
  // a silent no-op or an implicit in-memory table. The plugin itself
  // additionally fails registration when a metadata: true resource
  // has no value store registered for it.
  for (const resourceApp of Object.values(resources)) {
    const resConfig = (resourceApp as any)[RESOURCE_CONFIG];
    const installed = [...plugins, ...((resConfig?.plugins as Plugin[] | undefined) ?? [])];
    if (resConfig?.metadata === true && !installed.some((f) => f.name === "metadata")) {
      throw new Error(
        `Resource '${resConfig.name}' enables metadata: true but no metadata plugin is installed. ` +
          "Add createMetadataPlugin({ definitions, values: { " +
          `${resConfig.name}: <value store> } }) from @honocube/metadata to ` +
          "createApp/defineApi plugins, or remove metadata: true from the resource."
      );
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
