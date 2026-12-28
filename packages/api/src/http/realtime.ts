import type { Context } from "hono";
import { ApiError, errorBody, ValidationError } from "../utils/errors.js";
import type { EventBusSubscriptionFilter } from "../types.js";
import { resolveAppContext } from "../policy/request-context.js";
import { recordObservedError } from "../infra/observability.js";

/**
 * Builds the HTTP event-stream policy for a resource. The returned callback
 * runs the resource's global + local middleware, then authorizes read
 * access (list when enabled, otherwise detail — events are ids-only and
 * clients refetch through detail) and tenancy, and returns the
 * server-derived stream filter. It is attached to the resource app so the
 * composed global stream uses the same policy.
 */
export function createRealtimePolicy(
  globalConfig: any,
  config: any,
  checkRateLimit: (c: Context, appContext: any) => Promise<void>,
  checkAccess: (appContext: any, action: "list" | "detail") => Promise<void>,
  resolveTenancyContext: (c: Context, appContext: any, adapter: any) => Promise<any>,
  getAdapter: (c: Context) => any,
  methods?: Set<string>
): (c: Context, options?: { fresh?: boolean }) => Promise<EventBusSubscriptionFilter | undefined> {
  const realtimeSubscription = async (c: Context, options?: { fresh?: boolean }) => {
    // Shared request snapshot; SSE reauth passes fresh so revocation lands.
    const appContext = await resolveAppContext(c, globalConfig, options);
    await checkRateLimit(c, appContext);
    await checkAccess(appContext, methods && !methods.has("list") && methods.has("detail") ? "detail" : "list");

    const tenancy = await resolveTenancyContext(c, appContext, getAdapter(c));
    if (tenancy.isTenancyActive && tenancy.isBypassed) {
      throw ApiError.forbidden("Tenant-bypassed connections are not allowed on tenant-scoped event streams.");
    }
    const tenantVal = tenancy.tenantVal;
    const tenantIds = tenancy.isTenancyActive
      ? (Array.isArray(tenantVal) ? tenantVal : tenantVal != null && tenantVal !== "" ? [tenantVal] : []).map(String)
      : undefined;
    if (tenancy.isTenancyActive && !tenantIds?.length) {
      throw new ApiError(400, "TENANT_REQUIRED", "A tenant identifier is required for an event stream.");
    }
    return {
      resource: config.name,
      ...(tenantIds?.length === 1 ? { tenantId: tenantIds[0] } : {}),
      ...(tenantIds?.length ? { tenantIds } : {}),
      ...(tenancy.isTenancyActive ? { tenantFilterRequired: true } : {}),
    };
  };

  const realtimeErrorResponse = (err: any, c: Context): Response => {
    if (err instanceof ApiError) {
      if (err.status >= 500) recordObservedError(c, err, false);
      if (err.headers) for (const [key, value] of Object.entries(err.headers)) c.header(key, value);
      return c.json(errorBody(err), err.status);
    }
    if (err instanceof ValidationError) {
      return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: err.message, details: err.issues } }, 400);
    }
    globalConfig?.logger?.error("Internal Error:", err);
    recordObservedError(c, err, true);
    return c.json({ success: false, error: { code: "INTERNAL_ERROR", message: "Internal Server Error" } }, 500);
  };

  return async (c: Context, options?: { fresh?: boolean }): Promise<EventBusSubscriptionFilter | undefined> => {
    const middleware = [...(globalConfig?.middleware ?? []), ...(config.middleware ?? [])];
    let i = -1;
    const dispatch = async (index: number): Promise<void> => {
      if (index <= i) throw new Error("next() called multiple times");
      i = index;
      let result: any;
      try {
        if (index < middleware.length) {
          result = await middleware[index]!(c as any, () => dispatch(index + 1));
        } else {
          result = await realtimeSubscription(c, options);
          c.set("honocube.realtime.filter", result);
        }
      } catch (err) {
        result = realtimeErrorResponse(err, c);
      }
      if (result instanceof Response) c.res = result;
    };
    await dispatch(0);
    return (c as any).get("honocube.realtime.filter");
  };
}
