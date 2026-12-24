# Mutation Idempotency

Network requests can fail unexpectedly — a client may send a payment or order request, the server executes the mutation, but a network disconnect prevents the response from reaching the client. When the client retries, without idempotency controls, the user might be billed twice or create duplicate records.

Honocube's idempotency engine makes mutations (`POST`, `PUT`, `PATCH`, `DELETE`) carrying an `Idempotency-Key` header safe to retry: the key is claimed atomically before execution, only 2xx responses are cached for replay, and replay re-authorizes the caller before revealing anything about the prior request.

---

## Configuration

Enable it at app level (all resources) or per resource. The storage port is the decision that matters: the implicit default is in-memory, which is correct on one long-lived process (`runtime: "node-single"`) and throws at startup under `runtime: "workers"` / `"node-multi"`, where per-isolate/per-instance maps would split the key space. For shared deployments a store ships in the box for every dialect (`createSqliteIdempotencyStorage`, `createPostgresIdempotencyStorage`, `createMysqlIdempotencyStorage` — gists in the [feature-tables guide](../guides/feature-tables.md)):

```typescript
import { createApp, createSqliteIdempotencyStorage } from "@honocube/api";

const app = createApp({
  adapter,
  runtime: "workers", // or "node-multi"
  idempotency: {
    enabled: true,
    ttlMs: 24 * 60 * 60 * 1000, // replay window (default 24h)
    // leaseMs: in-flight claim lease (default min(ttlMs, 60s));
    // a crashed request's claim can be reclaimed after it.
    storage: createSqliteIdempotencyStorage(adapter),
  },
});
```

`createSqliteIdempotencyStorage` needs the `honocube_idempotency` table — create it in your migrations with the exported `declareSqliteIdempotencyTable()` schema factory or the DDL in the `@honocube/api` README ("Idempotency storage"). The executor may be a Honocube adapter, a Drizzle SQLite db, a D1-shaped binding, or a getter returning one. The store never creates the table and has no in-memory fallback; run its `cleanupExpired()` periodically to bound growth. The [Workers/D1](../guides/deploy-cloudflare-workers-d1.md) and [VPS/Node](../guides/deploy-vps-node.md) examples wire it end to end.

Per-resource override uses the same shape (`idempotency: { enabled, ttlMs, leaseMs, storage }` in the resource config); resources without their own storage share the app-level key space — there is no per-resource memory fallback. The header name is fixed: `Idempotency-Key` (or `x-idempotency-key`).

---

## How It Works

When a mutation request arrives with an `Idempotency-Key` header:

```http
POST /payments
Idempotency-Key: 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d
Content-Type: application/json

{
  "amount": 49.99,
  "currency": "USD"
}
```

Keys are scoped to the caller (actor/tenant), so two callers may reuse the same key value independently.

1. **Atomic claim.** The engine claims the key with one atomic compare-and-swap (`claim` on the storage port) before executing. Two concurrent requests with the same key cannot both execute: the loser gets `409 IDEMPOTENCY_KEY_LOCKED` with `Retry-After` while the first is in flight.
2. **Payload fingerprinting.** A SHA-256 fingerprint covers method, path (with query), body, and precondition headers (`If-Match` / `If-None-Match`). Reusing the key with a different request answers `422 IDEMPOTENCY_KEY_MISMATCH`.
3. **Cached response replay.** On a 2xx response the status, headers (minus `Set-Cookie` and friends) and body are stored; a retry within `ttlMs` replays them with `Idempotent-Replayed: true`. Replay re-authorizes first — a revoked caller learns nothing about the prior request.
4. **Error recovery.** A non-2xx response or a thrown handler releases the claim (owner-only), so the client can safely retry; errors are never cached and replayed.

---

## Implementing the storage port yourself

For another database or Redis, implement `claim` / `complete` / `release` as atomic compare-and-swap operations — a get/set-only store cannot claim atomically, so a legacy get/set-only storage throws at startup unless you explicitly accept the race with `idempotency: { allowLegacyStorage: true }`. Reference SQL for SQLite/D1 (and the PostgreSQL shape) is in the `@honocube/api` README, "Idempotency storage" section.

```typescript
import type { IdempotencyStorage } from "@honocube/api";

// claim(key, record): insert fresh, or reclaim only an expired row,
// in ONE atomic statement; return { acquired: true } or
// { acquired: false, existing } with the live record.
// complete(key, claimToken, record): owner-only, 2xx only.
// release(key, claimToken): owner-only, in-flight only.
// get/delete/clear: legacy port surface (get hides expired rows).
export declare const myStorage: IdempotencyStorage;
```
