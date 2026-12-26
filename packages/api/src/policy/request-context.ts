/**
 * Request-scoped appContext resolution.
 *
 * `getContext` is a capability snapshot taken at request start: within one
 * request every surface (resource handlers, realtime policy, custom
 * actions, import, idempotency scoping, docs) sees the SAME appContext
 * object, resolved once. Role/permission memoisation keys off that
 * object's identity, so a fresh request — which resolves a fresh
 * appContext — always re-reads capabilities. Nothing is cached across
 * requests.
 *
 * The one deliberate exception is SSE re-authorization: a stream outlives
 * its request, so reauth passes `{ fresh: true }` to take a new snapshot
 * (role/tenant revocation must land on live connections).
 */
const APP_CONTEXT_PROMISE = Symbol("honocube.appContextPromise");
/** The snapshot value we published as `appContext`, so a fresh
 * resolution can tell it apart from one auth middleware set itself. */
const APP_CONTEXT_PUBLISHED = Symbol("honocube.appContextPublished");

/** Fallback for context-like objects without Hono's set/get. */
const fallbackMemos = new WeakMap<object, Promise<any>>();

function readMemo(c: any): Promise<any> | undefined {
  if (typeof c?.get === "function") return c.get(APP_CONTEXT_PROMISE);
  if (c && (typeof c === "object" || typeof c === "function")) return fallbackMemos.get(c);
  return undefined;
}

function writeMemo(c: any, promise: Promise<any> | undefined): void {
  if (typeof c?.set === "function") {
    c.set(APP_CONTEXT_PROMISE, promise);
    return;
  }
  if (c && (typeof c === "object" || typeof c === "function")) {
    if (promise) fallbackMemos.set(c, promise);
    else fallbackMemos.delete(c);
  }
}

/**
 * Resolves (once per request) and returns the appContext. Concurrent
 * callers share the in-flight promise. A rejection is evicted, so the
 * next caller retries `getContext` instead of inheriting a cached
 * failure. An `appContext` already set on the Hono context (by the docs/
 * plugin context setter or user middleware) is reused as the snapshot.
 */
export function resolveAppContext(
  c: any,
  globalConfig: any,
  options?: { fresh?: boolean }
): Promise<any> {
  if (!options?.fresh) {
    const memo = readMemo(c);
    if (memo) return memo;
    const preset = typeof c?.get === "function" ? c.get("appContext") : undefined;
    if (preset !== undefined) {
      const promise = Promise.resolve(preset);
      writeMemo(c, promise);
      return promise;
    }
  }

  if (options?.fresh && typeof c?.set === "function" &&
      c.get("appContext") !== undefined &&
      c.get("appContext") === c.get(APP_CONTEXT_PUBLISHED)) {
    // Clear only our own stale snapshot; an appContext auth middleware
    // set during this dispatch is the fresher source and is reused.
    c.set("appContext", undefined);
  } else if (options?.fresh) {
    const preset = typeof c?.get === "function" ? c.get("appContext") : undefined;
    if (preset !== undefined) {
      const promise = Promise.resolve(preset);
      writeMemo(c, promise);
      return promise;
    }
  }
  const promise: Promise<any> = (async () =>
    globalConfig?.getContext ? await globalConfig.getContext(c) : {})();
  writeMemo(c, promise);
  promise.then(
    (appContext) => {
      // Publish the snapshot where docs/plugin code already looks for it,
      // unless a fresher snapshot has replaced this one meanwhile.
      if (readMemo(c) === promise && typeof c?.set === "function") {
        c.set("appContext", appContext);
        c.set(APP_CONTEXT_PUBLISHED, appContext);
      }
    },
    () => {
      // Never cache a rejection: evict so a later caller can retry.
      if (readMemo(c) === promise) writeMemo(c, undefined);
    }
  );
  return promise;
}
