import type { Context, MiddlewareHandler } from "hono";
import type { AppLogger, ObservabilityConfig, RequestObservation } from "../types.js";

/**
 * Observability hooks (Saied, 2026-12-27): no package, no vendor.
 * The developer passes `observability` in app config; Honocube emits
 * structured request observations (requestId, timing, status,
 * resource) and slow-request warnings through the existing AppLogger
 * and/or their own metrics/tracing sink. Opt-in: absent config =
 * no middleware, no log noise. Slow *query* timing is reported at
 * request granularity with `slowMs` (the adapter boundary is the
 * developer's driver; per-SQL timing belongs to their DB logger).
 */

export function resolveRequestId(c: Context): string {
  const incoming = c.req.header("x-request-id");
  if (incoming && /^[A-Za-z0-9._-]{1,128}$/.test(incoming)) return incoming;
  const cryptoObj = (globalThis as any).crypto;
  if (cryptoObj?.randomUUID) return cryptoObj.randomUUID();
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function createObservabilityMiddleware(
  config: ObservabilityConfig | undefined,
  logger: AppLogger | undefined,
  resourceName: string
): MiddlewareHandler | undefined {
  if (!config) return undefined;
  const slowMs = config.slowMs ?? 1000;
  return async (c, next) => {
    const requestId = resolveRequestId(c);
    c.set("requestId" as never, requestId as never);
    c.header("x-request-id", requestId);
    const started = performance.now();
    let error: unknown;
    try {
      await next();
    } catch (err) {
      error = err;
      throw err;
    } finally {
      const durationMs = Math.round((performance.now() - started) * 100) / 100;
      const observation: RequestObservation = {
        requestId,
        resource: resourceName,
        method: c.req.method,
        path: c.req.path,
        status: error ? 500 : c.res.status,
        durationMs,
        slow: durationMs >= slowMs,
        ...(error ? { error: error instanceof Error ? error.message : String(error) } : {}),
      };
      try {
        config.onRequest?.(observation);
        if (observation.slow) config.onSlowRequest?.(observation);
        if (error) config.onError?.(observation, error);
      } catch {
        // Observability must never break the request path.
      }
      if (config.log !== false && logger) {
        if (error) logger.error("request failed", error, observation);
        else if (observation.slow) logger.warn("slow request", observation);
        else logger.info("request", observation);
      }
    }
  };
}

/** In-memory metrics sink for tests/small apps: counts + duration sum/max per resource+status. */
export function createMemoryMetrics() {
  const buckets = new Map<string, { count: number; totalMs: number; maxMs: number; errors: number }>();
  return {
    onRequest(observation: RequestObservation) {
      const key = `${observation.resource}:${observation.method}:${observation.status}`;
      const bucket = buckets.get(key) ?? { count: 0, totalMs: 0, maxMs: 0, errors: 0 };
      bucket.count++;
      bucket.totalMs += observation.durationMs;
      bucket.maxMs = Math.max(bucket.maxMs, observation.durationMs);
      if (observation.status >= 500) bucket.errors++;
      buckets.set(key, bucket);
    },
    snapshot() {
      return [...buckets.entries()].map(([key, b]) => ({
        key, ...b, avgMs: b.count ? Math.round((b.totalMs / b.count) * 100) / 100 : 0,
      }));
    },
    clear() { buckets.clear(); },
  };
}
