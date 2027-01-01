/**
 * Cloudflare/D1-first auth helpers.
 *
 * On Workers + D1 every sequential query is a network round trip to the
 * D1 primary region. The expensive pattern is not one query — it is
 * session -> membership -> organization -> role -> permissions, each
 * waiting on the previous. Load memberships/permissions with ONE joined
 * query in your app, then cache that result briefly per isolate with
 * these helpers. Short TTLs keep revocation delay bounded; this is a
 * latency cache, never a source of truth.
 */

export interface TtlCacheOptions {
  /** Milliseconds an entry stays fresh. Default 30_000. */
  ttlMs?: number;
  /** Maximum entries before oldest-first eviction. Default 1_000. */
  maxEntries?: number;
  /** Clock override for tests. */
  now?: () => number;
}

export interface TtlCache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
  delete(key: string): void;
  clear(): void;
  readonly size: number;
}

export function createTtlCache<T>(options: TtlCacheOptions = {}): TtlCache<T> {
  const ttlMs = options.ttlMs ?? 30_000;
  const maxEntries = options.maxEntries ?? 1_000;
  const now = options.now ?? Date.now;
  const entries = new Map<string, { value: T; expiresAt: number }>();
  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt <= now()) {
        entries.delete(key);
        return undefined;
      }
      return entry.value;
    },
    set(key, value) {
      entries.delete(key);
      entries.set(key, { value, expiresAt: now() + ttlMs });
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    delete(key) {
      entries.delete(key);
    },
    clear() {
      entries.clear();
    },
    get size() {
      return entries.size;
    },
  };
}

/**
 * Wrap a one-joined-query membership/permission loader with a short TTL
 * cache and in-flight de-duplication, keyed by user id. Concurrent
 * requests for the same user share one D1 round trip; repeat requests
 * within the TTL make none. Loader failures are never cached.
 */
export function cacheAuthLoader<T>(
  loader: (userId: string) => Promise<T>,
  options: TtlCacheOptions = {},
): (userId: string) => Promise<T> {
  const cache = createTtlCache<T>(options);
  const inFlight = new Map<string, Promise<T>>();
  return (userId) => {
    const cached = cache.get(userId);
    if (cached !== undefined) return Promise.resolve(cached);
    const pending = inFlight.get(userId);
    if (pending) return pending;
    const promise = loader(userId).then(
      (value) => {
        cache.set(userId, value);
        inFlight.delete(userId);
        return value;
      },
      (error) => {
        inFlight.delete(userId);
        throw error;
      },
    );
    inFlight.set(userId, promise);
    return promise;
  };
}
