import { Hono, Context } from "hono";
import type { Feature } from "@honocube/contracts";
import type { ApiOptions, OpenApiDocsConfig, AppConfig, ExtractVersion, ApiApp, EventBusSubscriptionFilter } from "../types.js";
import { generateOpenApiSpec, renderScalarDocsHtml } from "../utils/openapi.js";
import { realtimeStreamResponse } from "../events/stream.js";
import { ApiError, errorBody } from "../utils/errors.js";

/**
 * Builds the composed Hono API from resource sub-apps: docs/spec routes with
 * shared middleware, the guarded global realtime stream, and the optional
 * feature mount seam. The resulting app also carries its internal resource/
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
  }
): ApiApp<Env, TResources, ExtractVersion<V>> {
  const { resourceConfig: RESOURCE_CONFIG, apiConfig: API_CONFIG, realtimePolicy: REALTIME_POLICY } = configSymbols;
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

  // Feature mount seam (RFC 0003 Phase 3): optional packages register their
  // routes and sinks here. Nothing is mounted unless a feature is passed
  // (createApp forwards `features` through its defineApi options).
  const features: Feature[] = (versionOrOptions as any)?.features ?? [];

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
