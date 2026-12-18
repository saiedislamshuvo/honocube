import type { Context } from "hono";
import { ApiError } from "../utils/errors.js";
import type { TenancyValue } from "../types.js";
import { assertStoreChoice, tagMemoryStore } from "@honocube/contracts";
import { createMemoryRateLimitStore, parseWindow } from "../utils/rate-limit.js";
import { getClientIp, isTrustProxy } from "../http/request-info.js";

/**
 * One shared implicit rate-limit fallback per app config (P0.6 hoist):
 * resources without their own store share limits instead of each
 * counting in a private map. Weakly keyed so apps can be GC'd.
 */
const sharedFallbackStores = new WeakMap<object, any>();

/**
 * Builds the request-level service policies for a resource: cache key
 * derivation (including tenant/caller identity) and rate limiting through the
 * configured store. Generic service concerns — no resource business logic.
 */
export function createServicePolicies(globalConfig: any, config: any) {
  const getCacheKey = (
    c: Context,
    type: string,
    id: string | number | undefined,
    appContext: any,
    tenantVal?: TenancyValue,
    isBypassed?: boolean
  ): string | null => {
    if (!config.cache?.enabled || !globalConfig?.cache) return null;

    const keyBy = config.cache.keyBy;
    if (!keyBy) return null;

    const caller = keyBy(appContext, c.req.query());
    if (caller === undefined || caller === null || caller === "") return null;

    const queryStr = new URL(c.req.url).search;
    let tenantSegment = "";
    const isSkipped = config.tenancy === false || (typeof config.tenancy === "object" && config.tenancy?.skip === true);
    if (globalConfig?.tenancy && !isSkipped) {
      if (isBypassed) {
        tenantSegment = ":tenant:bypass";
      } else if (tenantVal !== undefined && tenantVal !== null) {
        const valStr = Array.isArray(tenantVal) ? [...tenantVal].map(String).sort().join(",") : String(tenantVal);
        tenantSegment = `:tenant:${valStr}`;
      }
    }
    return `res:${config.name}:${type}${id ? `:${id}` : ""}${tenantSegment}:${caller}:${queryStr}`;
  };

  const invalidateCache = async () => {
    if (globalConfig?.cache && config.cache?.enabled) {
      await globalConfig.cache.clear(`res:${config.name}:`);
    }
  };

  // Fail-fast defaults (P0.6): a resource that enables rate limiting
  // without a store inherits the app-level store when there is one;
  // otherwise it would silently get a private per-resource memory map
  // (the old behaviour — limits split per resource as well as per
  // instance). The fallback is now one shared app-level store, and
  // choosing it is asserted against the declared runtime at
  // defineResource time, not on the first request.
  const runtimeState = {
    runtime: globalConfig?.runtime,
    state: globalConfig?.state,
    warn: (message: string) => { if (globalConfig?.logger?.warn) globalConfig.logger.warn(message); else console.warn(message); },
  };
  const rateLimitEnabled = Boolean(config.rateLimit ?? globalConfig?.rateLimit);
  const inheritedStore = config.rateLimit?.store ?? globalConfig?.rateLimit?.store;
  if (rateLimitEnabled) {
    if (inheritedStore) {
      // Tag source distinguishes the app-level implicit default from an
      // explicitly passed memory store; warn-once dedupes createApp.
      assertStoreChoice({ concern: "rate-limit", store: inheritedStore, ...runtimeState });
    } else if (!globalConfig?.rateLimiter) {
      assertStoreChoice({
        concern: "rate-limit",
        source: "implicit",
        guidance: "Pass rateLimit.store (resource or app level) for shared limits.",
        ...runtimeState,
      });
    }
  }
  const fallbackStore = (): any => {
    if (globalConfig && typeof globalConfig === "object") {
      let store = sharedFallbackStores.get(globalConfig);
      if (!store) {
        store = tagMemoryStore(createMemoryRateLimitStore(), "rate-limit", "implicit");
        sharedFallbackStores.set(globalConfig, store);
      }
      return store;
    }
    return tagMemoryStore(createMemoryRateLimitStore(), "rate-limit", "implicit");
  };

  const checkRateLimit = async (c: Context, appContext: any) => {
    const rateLimitConfig = config.rateLimit ?? globalConfig?.rateLimit;
    if (!rateLimitConfig) return;

    const limit = rateLimitConfig.limit;
    const windowMs = rateLimitConfig.windowMs ?? parseWindow(rateLimitConfig.window);
    const keyFn = rateLimitConfig.keyGenerator ?? rateLimitConfig.key;
    const key = keyFn
      ? await keyFn(c as any, appContext)
      : `${c.req.path}:${getClientIp(c, { trustProxy: isTrustProxy(globalConfig) }) || "anon"}`;

    // Legacy RateLimiter support (where user passed rateLimiter with only .check and no store):
    if (globalConfig?.rateLimiter && !rateLimitConfig.store && !globalConfig?.rateLimit?.store && !("increment" in globalConfig.rateLimiter)) {
      const allowed = await globalConfig.rateLimiter.check(key, limit, rateLimitConfig.window ?? `${windowMs}ms`);
      if (!allowed) throw ApiError.tooManyRequests();
      return;
    }

    const store =
      rateLimitConfig.store ??
      globalConfig?.rateLimit?.store ??
      (globalConfig?.rateLimiter && "increment" in globalConfig.rateLimiter ? (globalConfig.rateLimiter as any) : undefined) ??
      fallbackStore();

    const cost = rateLimitConfig.cost ? rateLimitConfig.cost(c as any) : 1;
    const result = await store.increment(key, cost, limit, windowMs);

    c.header("RateLimit-Limit", String(result.limit));
    c.header("RateLimit-Remaining", String(result.remaining));
    c.header("RateLimit-Reset", String(result.reset));

    if (!result.allowed) {
      const retryAfter = result.retryAfter ?? result.reset;
      c.header("Retry-After", String(retryAfter));
      throw new ApiError(
        429,
        "TOO_MANY_REQUESTS",
        "Too Many Requests",
        undefined,
        {
          "Retry-After": String(retryAfter),
          "RateLimit-Limit": String(result.limit),
          "RateLimit-Remaining": "0",
          "RateLimit-Reset": String(result.reset),
        }
      );
    }
  };

  return { getCacheKey, invalidateCache, checkRateLimit };
}
