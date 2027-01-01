---
title: Deploy on Cloudflare Workers + D1
---

# Deploy on Cloudflare Workers + D1

This guide wires a `posts` resource on D1 behind an API-key gate,
with guarded docs, write-guard atomicity and the shipped
idempotency store, in your own app. Templates/starters live
outside this repository; Honocube stays the builder. New to
Honocube? Start with [Installation](../getting-started/installation.md).

:::warning Unreleased main
These docs describe the current `main` branch, which is **not yet
published**. npm `latest` for `@honocube/api` is **2.0.2**, and the
other `@honocube/*` packages and APIs described here are not yet on
npm — install commands will not fetch the code these pages describe
until the next release. To try `main`, clone the monorepo and use
the workspace packages; expect breaking changes before release.
:::

## 1. Create the database and secret

```bash
npm install @honocube/api hono drizzle-orm zod
npm install -D wrangler @cloudflare/workers-types
npx wrangler d1 create my-app
```

Put the printed `database_id` into `wrangler.jsonc` (binding name
`DB`), then set the API key as a secret — never in `wrangler.jsonc`
or git:

```bash
npx wrangler secret put API_KEY
```

For local development, put `API_KEY=...` in `.dev.vars` (gitignored).

## 2. Migrations: you own the schema

Honocube imposes no tables. Your first migration
(`migrations/0001_init.sql`) creates three:

- `posts` — your resource table.
- `write_guards` — opt-in table required by
  `atomicity: { writeGuard: true }` (below).
- `idempotency_keys` — backing table for the shipped
  idempotency store (below).

Apply them locally and remotely:

```bash
npx wrangler d1 migrations apply my-app --local
npx wrangler d1 migrations apply my-app --remote
```

Add your own tables the same way (drizzle-kit can generate the SQL
from `src/schema.ts`, where the two Honocube tables are declared
with `declareSqliteWriteGuardTable()` /
`declareSqliteIdempotencyTable()` so tooling sees them).

## 3. Wiring: adapter factory, explicit driver

Bindings only exist per request, so the adapter is a factory
reading `c.env.DB`, and the app is built lazily once per isolate:

```typescript
import { drizzle } from "drizzle-orm/d1";
import { createDrizzleAdapter, createSqliteIdempotencyStorage } from "@honocube/api";

const adapter = (c) =>
  createDrizzleAdapter(drizzle(c.env.DB), { dialect: "sqlite", driver: "d1" });
```

`driver: "d1"` is explicit on purpose: driver detection reads
constructor names, which Workers bundling/minification destroys.
An unidentified driver goes conservative (no assumed interactive
transactions) and CAS writes refuse — under `runtime: "workers"`
an unknown driver refuses at startup rather than guessing.

## 4. Declare `runtime: "workers"` (fail-fast stores)

```typescript
const app = createApp({
  adapter,
  runtime: "workers",
  atomicity: { writeGuard: true },
  idempotency: { enabled: true, storage: createSqliteIdempotencyStorage(() => env.DB) },
  middleware: [apiKeyMiddleware],
  getContext: () => ({ role: "api-key" }),
});
```

Several concerns can run on process-local state: rate-limit store,
idempotency storage, realtime event bus — and plugin stores, when
you explicitly choose a memory store (table-owning plugins require
an explicit store; there is no implicit default). On Workers
that means one map per isolate — silently split state. Declaring
`runtime: "workers"` makes an *implicit* in-memory default throw at
startup, naming the concern; pass a shared store (as above for
idempotency), pass an explicit memory store if you truly accept
per-isolate semantics (allowed, with a warning), or opt out with
`state: { memoryStores: "allow" }`. `strategy: "none"` (non-atomic
writes) likewise throws under `workers` unless explicitly allowed.

## 5. Idempotency: the shipped shared store

`createSqliteIdempotencyStorage` implements the atomic
`claim`/`complete`/`release` port over `idempotency_keys`, so
two isolates cannot both execute one `Idempotency-Key`. The
executor may be a Honocube adapter, a Drizzle SQLite db, a
D1-shaped binding (`prepare(sql).bind(...params).all()`), or a
getter returning one — the getter form defers binding access to
first use. Semantics: one atomic
upsert claim (reclaiming only expired rows), owner-only complete
caching 2xx only, owner-only release; replay re-authorizes first.
The store never creates its table and has no in-memory fallback —
a missing table fails loudly on first use. Run
`storage.cleanupExpired()` periodically (e.g. a Cron Trigger) to
bound table growth. See also [Idempotency](../core-concepts/idempotency.md).

## 6. Atomicity on D1: write guard, nested-create caveat

D1 batches atomically but has no interactive transaction.
Compare-and-swap writes (version/workflow/scope-predicated update,
delete, restore — e.g. `If-Match` with `versionControl`) need the
write guard: with `atomicity: { writeGuard: true }` and the
`write_guards` table present, a CAS mismatch aborts and
rolls back the whole batch. Without it those writes are refused
before anything is prepared (`ATOMIC_BATCH_GUARD_REQUIRED`) —
never a 409 after row 1 already committed.

Two things D1 still cannot do, refused loudly rather than faked:

- **Nested create without a client-generated `id`** (parent +
  relation children, or an outbox entry needing the generated id)
  is refused with `D1_NESTED_TRANSACTION_UNSUPPORTED`. Supply a
  client-generated UUID as `id` (parent and children then run as
  one batch), split the create into separate calls, or use a
  driver with interactive transactions.
- **Transactional posting** (`workflow.hooks.transactionalAfterTransition`)
  needs an interactive transaction to run imperative logic inside;
  on D1 it is refused before prepare with
  `TRANSACTIONAL_TRANSITION_UNSUPPORTED`. Post from
  `afterTransition`/outbox consumers and accept non-atomicity, or
  use libSQL/PostgreSQL/MySQL for posting resources.

## 7. Auth: API key first, your auth in production

Gate everything (resources and docs) with an
`x-api-key` middleware plus resource `authorize` and
`docs.authorize` — no `public: true`. Missing/wrong key: 401. No
`API_KEY` secret configured: 500, fail-closed. `GET /health` is
the one unauthenticated route, for platform probes.

That shared secret is only a first gate. For per-user identity,
resolve your session/JWT in `getContext` / `AppConfig.auth`
(`resolve`/`getRole`/`can`) and tighten `authorize` per
resource/action — see [Auth](../core-concepts/auth.md) and
[Multi-Tenancy & Access Control](./multi-tenancy-and-rbac.md).

## 8. Deploy and verify

```bash
npx wrangler deploy
curl https://your-worker.example.workers.dev/health
curl -X POST https://your-worker.example.workers.dev/posts \
  -H 'content-type: application/json' \
  -H "x-api-key: $API_KEY" \
  -d '{"title":"Hello Workers","content":"First post"}'
curl https://your-worker.example.workers.dev/posts -H "x-api-key: $API_KEY"
```

Docs live at `/docs` (spec at `/openapi.json`) behind the same key.

## 9. Backup

Honocube ships no backup feature; use D1's native tooling (see
[Backup & Recovery](./backup-ops.md)):

```bash
npx wrangler d1 export my-app --remote --output ./backups/d1-$(date +%F).sql
```

Schedule the export (Cron Trigger / CI) and push the dump to R2 or
an external bucket. Restore into a scratch database and boot the
API against it quarterly — an untested backup is a hope.

## 10. Performance defaults: query count is latency

On D1, every **sequential** query is a round trip to the D1 primary
region. A fast local app can feel slow on Workers purely from query
count: session → membership → organization → role → permissions →
the actual list query is six round trips before any data moves.

Defaults that keep a Cloudflare-first app fast:

- **One joined auth query.** Load memberships with their organization
  and role in a single join — never member rows, then one query per
  organization. Index `member(user_id, organization_id)`.
- **Cache it briefly.** Wrap that loader in `cacheAuthLoader` from
  `@honocube/api` (30s per-isolate TTL, in-flight de-duplication,
  failures never cached). Revocation delay is bounded by the TTL.
- **Better Auth cookie cache.** Enable
  `session: { cookieCache: { enabled: true, maxAge: 5 * 60 } }` so
  session resolution usually skips D1 entirely.
- **Batch dashboard/report queries** with D1 `db.batch([...])` — one
  round trip for all aggregate statements, not one per widget.
- **Smart Placement.** `"placement": { "mode": "smart" }` in
  `wrangler.jsonc` runs the Worker near D1, so the user pays one
  round trip instead of one per query.
- **Create D1 near your users.** `wrangler d1 create my-app
  --location apac` (or your region) — the primary region is fixed at
  creation; a database on another continent taxes every query.
  Read replication (D1 sessions API) is the next lever for reads.

Reuse the resolved actor/memberships from request context in
`/me`-style endpoints instead of querying them again.
