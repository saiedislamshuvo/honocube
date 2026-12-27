import type { Context } from "hono";
import { ApiError } from "../utils/errors.js";
import type { TenancyValue } from "../types.js";
import { assertStoreChoice, tagMemoryStore } from "@honocube/contracts";
import { createMemoryRateLimitStore, parseWindow } from "./rate-limit.js";
import { getClientIp, isTrustProxy } from "../http/request-info.js";
import { getUserRoles } from "../policy/roles.js";
import { deniedReadFields } from "../policy/access/field.js";
import { canMemoised } from "../policy/auth-permission.js";

/** cyrb53 — small deterministic hash; cache keys need no crypto strength. */
function hashPolicy(material: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < material.length; i++) {
    const ch = material.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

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
  /**
   * Cache key derivation (H11). The cached body was projected under the
   * caller's policy at write time, so the key must change when that
   * policy does: a policy fingerprint (roles, record-independent FLAC
   * denials, declarative permission outcomes) is hashed into every key.
   * A demoted caller therefore misses entries cached while privileged
   * instead of being served the old projection. `cache.keyBy` remains
   * the caller dimension and must still capture anything else the
   * projection depends on (e.g. a `scope` closure over appContext).
   *
   * When tenancy is configured for the resource but no tenant resolved
   * (and the caller is not an explicit bypass), caching is refused:
   * an empty tenant segment would be shared across tenants.
   */
  const getCacheKey = async (
    c: Context,
    type: string,
    id: string | number | undefined,
    appContext: any,
    tenantVal?: TenancyValue,
    isBypassed?: boolean
  ): Promise<string | null> => {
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
      } else if (tenantVal !== undefined && tenantVal !== null && tenantVal !== "") {
        const valStr = Array.isArray(tenantVal) ? [...tenantVal].map(String).sort().join(",") : String(tenantVal);
        tenantSegment = `:tenant:${valStr}`;
      } else {
        return null;
      }
    }

    const roles = [...(await getUserRoles(globalConfig, appContext))].sort();
    const denied = [...(await deniedReadFields(config, globalConfig, appContext))].sort();
    const permissions: string[] = [];
    if (globalConfig?.auth?.can && config.permissions) {
      for (const [action, permission] of Object.entries(config.permissions as Record<string, any>)) {
        if (typeof permission !== "string") continue;
        let granted = false;
        try {
          granted = await canMemoised(globalConfig.auth, appContext, permission, undefined);
        } catch {
          granted = false;
        }
        permissions.push(`${action}=${granted ? 1 : 0}`);
      }
      permissions.sort();
    }
    const policyHash = hashPolicy(JSON.stringify({ roles, denied, permissions }));

    return `res:${config.name}:${type}${id ? `:${id}` : ""}${tenantSegment}:policy:${policyHash}:${caller}:${queryStr}`;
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
  const rateLimitEnabled = Boolean((config.rateLimit ?? globalConfig?.rateLimit)?.enabled !== false && (config.rateLimit ?? globalConfig?.rateLimit));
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
    // Opt-in, default off; per-resource config overrides app config,
    // and `enabled: false` on the resource disables an inherited limit.
    const rateLimitConfig = config.rateLimit ?? globalConfig?.rateLimit;
    if (!rateLimitConfig || rateLimitConfig.enabled === false) return;

    const limit = rateLimitConfig.limit;
    const windowMs = rateLimitConfig.windowMs ?? parseWindow(rateLimitConfig.window);
    const keyFn = rateLimitConfig.keyGenerator ?? rateLimitConfig.key;
    const ip = getClientIp(c, { trustProxy: isTrustProxy(globalConfig) }) || "anon";
    const identity = (): string => {
      const ctx = appContext ?? {};
      const tenant = ctx.tenantId ?? ctx.tenant?.id ?? ctx.organizationId;
      const user = ctx.userId ?? ctx.user?.id ?? ctx.id;
      switch (rateLimitConfig.keyBy ?? "ip") {
        case "tenant":
          return tenant != null ? `tenant:${tenant}` : `ip:${ip}`;
        case "user":
          return user != null ? `user:${user}` : `ip:${ip}`;
        case "tenant-user":
          return tenant != null || user != null
            ? `tenant:${tenant ?? "-"}:user:${user ?? "-"}`
            : `ip:${ip}`;
        case "api-key": {
          const raw = c.req.header("x-api-key");
          // Hash, never store/log the raw key as a counter name.
          return raw ? `api-key:${hashPolicy(raw)}` : `ip:${ip}`;
        }
        default:
          return `ip:${ip}`;
      }
    };
    const key = keyFn
      ? await keyFn(c as any, appContext)
      : `${config.name}:${c.req.method}:${identity()}`;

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
