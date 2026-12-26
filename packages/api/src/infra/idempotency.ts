import { tagMemoryStore } from "@honocube/contracts";
import type { IdempotencyRecord, IdempotencyStorage } from "../types.js";

/**
 * Canonicalizes an object or array by sorting object keys recursively.
 * Ensures consistent serialization for payload fingerprinting regardless
 * of object property order.
 */
function canonicalize(val: any): any {
  if (val === null || typeof val !== "object") {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map(canonicalize);
  }
  const sorted: Record<string, any> = {};
  for (const key of Object.keys(val).sort()) {
    sorted[key] = canonicalize(val[key]);
  }
  return sorted;
}

/**
 * Computes a deterministic SHA-256 fingerprint for a mutation request:
 * method + path + canonicalized body.
 */
export async function computeFingerprint(
  method: string,
  path: string,
  bodyText: string,
  preconditionHeaders?: Record<string, string | undefined>
): Promise<string> {
  let normalizedBody = bodyText;
  if (bodyText && bodyText.trim().length > 0) {
    try {
      const parsed = JSON.parse(bodyText);
      if (parsed && typeof parsed === "object") {
        normalizedBody = JSON.stringify(canonicalize(parsed));
      }
    } catch {
      // Non-JSON or malformed body: use raw body text directly
    }
  }

  // Precondition headers are part of the request identity (H5): replaying
  // with a different If-Match must not return the cached success.
  const preconditions = preconditionHeaders
    ? Object.entries(preconditionHeaders)
        .filter(([, v]) => v !== undefined && v !== "")
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k.toLowerCase()}=${v}`)
        .join("&")
    : "";
  const payload = `${method.toUpperCase()}:${path}:${normalizedBody}:${preconditions}`;
  const cryptoObj = (globalThis as any).crypto;
  if (!cryptoObj?.subtle) {
    throw new Error(
      "Web Crypto API (crypto.subtle) is not available in the current environment."
    );
  }

  const encoded = new TextEncoder().encode(payload);
  const hashBuffer = await cryptoObj.subtle.digest("SHA-256", encoded);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Default in-memory IdempotencyStorage with an atomic claim (H5).
 * The claim check-and-set contains no await, so within one isolate two
 * concurrent claims cannot both win. Multi-instance deployments need a
 * shared storage whose claim is a real CAS (Redis SET NX, SQL unique
 * insert, KV put-if-absent).
 */
export function createMemoryIdempotencyStorage(): IdempotencyStorage {
  const store = new Map<string, IdempotencyRecord>();
  const live = (key: string): IdempotencyRecord | null => {
    const record = store.get(key);
    if (!record) return null;
    if (Date.now() > record.expiresAt) {
      store.delete(key);
      return null;
    }
    return record;
  };

  return tagMemoryStore({
    async claim(key, record) {
      const existing = live(key);
      if (existing) return { acquired: false, existing };
      store.set(key, { ...record });
      return { acquired: true };
    },

    async complete(key, claimToken, record) {
      const existing = live(key);
      if (!existing || existing.status !== "in_flight" || existing.claimToken !== claimToken) {
        return false;
      }
      // Cache 2xx only — a cached 4xx would replay forever (H5).
      if (!record.response || record.response.status < 200 || record.response.status >= 300) {
        store.delete(key);
        return false;
      }
      store.set(key, { ...record, status: "completed" });
      return true;
    },

    async release(key, claimToken) {
      const existing = store.get(key);
      if (!existing || existing.claimToken !== claimToken) return false;
      store.delete(key);
      return true;
    },

    async get(key: string): Promise<IdempotencyRecord | null> {
      return live(key);
    },

    async set(key: string, record: IdempotencyRecord, ttlMs: number): Promise<void> {
      const expiresAt = record.expiresAt || Date.now() + ttlMs;
      store.set(key, { ...record, expiresAt });
    },

    async delete(key: string): Promise<void> {
      store.delete(key);
    },

    clear(): void {
      store.clear();
    },
  }, "idempotency");
}

/** True when a storage implements the atomic claim port (not legacy get/set). */
export function hasAtomicClaim(storage: any): boolean {
  return Boolean(
    storage &&
    typeof storage.claim === "function" &&
    typeof storage.complete === "function" &&
    typeof storage.release === "function"
  );
}

/**
 * Wraps a legacy get/set storage in the claim port. NOT atomic across
 * concurrent requests — only used behind the explicit
 * `allowLegacyStorage` opt-in, with a startup warning.
 */
export function wrapLegacyIdempotencyStorage(storage: any): IdempotencyStorage {
  return {
    async claim(key, record) {
      const existing = await storage.get(key);
      if (existing && Date.now() <= existing.expiresAt) {
        return { acquired: false, existing };
      }
      await storage.set(key, record, Math.max(0, record.expiresAt - Date.now()));
      return { acquired: true };
    },
    async complete(key, claimToken, record) {
      const existing = await storage.get(key);
      if (!existing || existing.claimToken !== claimToken) return false;
      if (!record.response || record.response.status < 200 || record.response.status >= 300) {
        await storage.delete?.(key);
        return false;
      }
      await storage.set(key, { ...record, status: "completed" }, Math.max(0, record.expiresAt - Date.now()));
      return true;
    },
    async release(key, claimToken) {
      const existing = await storage.get(key);
      if (!existing || existing.claimToken !== claimToken) return false;
      await storage.delete?.(key);
      return true;
    },
    get: (key) => storage.get(key),
    set: (key, record, ttlMs) => storage.set(key, record, ttlMs),
    delete: (key) => storage.delete?.(key),
    clear: () => storage.clear?.(),
  };
}
