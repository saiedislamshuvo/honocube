import { ApiError } from "../utils/errors.js";
import { computeFingerprint } from "../utils/idempotency.js";
import type { IdempotencyStorage } from "../types.js";

/**
 * Idempotency middleware (P0.2 / H5).
 *
 * Truth rules:
 * - The claim is atomic (storage.claim): two concurrent requests with
 *   the same key cannot both execute; the loser gets 409 + Retry-After.
 * - Authorization runs BEFORE any replay: a caller whose role was
 *   revoked since the original request gets 403, never the cached body.
 *   (Resource-level reauth; record-level FLAC of the cached body is not
 *   re-evaluated — stated residual.)
 * - Only 2xx responses are cached. A 4xx/5xx releases the claim so the
 *   same key can succeed later.
 * - The fingerprint includes precondition headers (If-Match), so a
 *   retry under a different precondition is a 422 mismatch, not a
 *   cached OCC bypass.
 * - Set-Cookie is stripped from cached and replayed headers.
 * - Keys arrive already actor/tenant-scoped from the caller.
 */
export interface IdempotencyMiddlewareDeps {
  storage: IdempotencyStorage;
  ttlMs: number;
  leaseMs: number;
  /** Actor/tenant-scoped storage key for this request. */
  scopedKey: (c: any, rawKey: string) => Promise<string>;
  /**
   * Re-authorize the caller for this operation before replaying.
   * Throws ApiError (403) when access no longer holds.
   */
  authorizeReplay: (c: any) => Promise<void>;
  logger?: any;
}

const STRIPPED_HEADERS = new Set(["content-length", "idempotent-replayed", "set-cookie"]);

export function createIdempotencyMiddleware(deps: IdempotencyMiddlewareDeps) {
  const { storage, ttlMs, leaseMs, scopedKey, authorizeReplay } = deps;

  return async (c: any, next: () => Promise<void>) => {
    const method = c.req.method.toUpperCase();
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      return await next();
    }
    const rawKey = c.req.header("idempotency-key") || c.req.header("x-idempotency-key");
    if (!rawKey || !rawKey.trim()) {
      return await next();
    }
    const trimmedKey = rawKey.trim();
    const storageKey = await scopedKey(c, trimmedKey);

    const rawBody = c.req.raw ? await c.req.raw.clone().text() : "";
    let reqPath = c.req.path;
    try {
      const url = new URL(c.req.url);
      if (url.search) reqPath += url.search;
    } catch {
      // fallback to c.req.path
    }
    const fingerprint = await computeFingerprint(method, reqPath, rawBody, {
      "if-match": c.req.header("if-match"),
      "if-none-match": c.req.header("if-none-match"),
    });

    const claimToken =
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : Math.random().toString(36).slice(2) + Date.now().toString(36);
    const now = Date.now();
    const claim = await storage.claim(storageKey, {
      status: "in_flight",
      fingerprint,
      claimToken,
      createdAt: now,
      expiresAt: now + leaseMs,
    });

    if (!claim.acquired) {
      const existing = claim.existing;
      // Re-authorize before revealing anything about the prior request:
      // no cached body, no mismatch detail, for a revoked caller.
      await authorizeReplay(c);
      if (!existing || existing.fingerprint !== fingerprint) {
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
            if (!STRIPPED_HEADERS.has(k.toLowerCase())) c.header(k, v);
          }
        }
        const body = existing.response.body;
        if (body === null || body === undefined || body === "") {
          return c.body(null, existing.response.status as any);
        }
        return c.json(body, existing.response.status as any);
      }
      // Completed without a response should not exist; treat as locked.
      throw new ApiError(409, "IDEMPOTENCY_KEY_LOCKED",
        `A request with idempotency key '${trimmedKey}' is currently being processed.`);
    }

    let nextThrew = false;
    try {
      await next();
    } catch (err) {
      nextThrew = true;
      await storage.release(storageKey, claimToken);
      throw err;
    }

    const status = c.res?.status ?? 0;
    if (nextThrew || status < 200 || status >= 300) {
      // Cache 2xx only: 4xx/5xx release the claim for a later retry.
      await storage.release(storageKey, claimToken);
      return;
    }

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
      resClone.headers.forEach((val: string, key: string) => {
        if (!STRIPPED_HEADERS.has(key.toLowerCase())) headers[key] = val;
      });
      await storage.complete(storageKey, claimToken, {
        status: "completed",
        fingerprint,
        claimToken,
        response: { status, headers, body },
        createdAt: now,
        expiresAt: Date.now() + ttlMs,
      });
    } catch (saveErr) {
      deps.logger?.error?.("Failed to cache idempotent response:", saveErr);
      await Promise.resolve(storage.release(storageKey, claimToken)).catch(() => {});
    }
  };
}
