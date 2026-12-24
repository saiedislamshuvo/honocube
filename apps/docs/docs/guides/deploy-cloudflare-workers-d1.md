---
title: Deploy on Cloudflare Workers + D1
---

# Deploy on Cloudflare Workers + D1

The runnable starter for this guide is
[`examples/api-workers`](https://github.com/saiedislamshuvo/honocube/tree/main/examples/api-workers)
in the repo: a `posts` resource on D1 behind an API-key gate, with
guarded docs, write-guard atomicity and the shipped idempotency
store. This page explains the deployment decisions in it. New to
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
npx wrangler d1 create honocube-example
```

Put the printed `database_id` into `wrangler.jsonc` (binding name
`DB`), then set the API key as a secret — never in `wrangler.jsonc`
or git:

```bash
npx wrangler secret put API_KEY
```

For local development, put `API_KEY=...` in `.dev.vars` (gitignored).

## 2. Migrations: you own the schema

Honocube imposes no tables. The example's
`migrations/0001_init.sql` creates three:

- `posts` — your resource table.
- `honocube_write_guard` — opt-in table required by
  `atomicity: { writeGuard: true }` (below).
- `honocube_idempotency` — backing table for the shipped
  idempotency store (below).

Apply them locally and remotely:

```bash
npx wrangler d1 migrations apply honocube-example --local
npx wrangler d1 migrations apply honocube-example --remote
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
`claim`/`complete`/`release` port over `honocube_idempotency`, so
two isolates cannot both execute one `Idempotency-Key`. The
executor may be a Honocube adapter, a Drizzle SQLite db, a
D1-shaped binding (`prepare(sql).bind(...params).all()`), or a
getter returning one — the getter form defers binding access to
first use, which is what the example uses. Semantics: one atomic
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
`honocube_write_guard` table present, a CAS mismatch aborts and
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

## 7. Auth: API key in the example, your auth in production

The example gates everything (resources and docs) with an
`x-api-key` middleware plus resource `authorize` and
`docs.authorize` — no `public: true`. Missing/wrong key: 401. No
`API_KEY` secret configured: 500, fail-closed. `GET /health` is
the one unauthenticated route, for platform probes.

That shared secret is starter-grade. For per-user identity,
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
npx wrangler d1 export honocube-example --remote --output ./backups/d1-$(date +%F).sql
```

Schedule the export (Cron Trigger / CI) and push the dump to R2 or
an external bucket. Restore into a scratch database and boot the
API against it quarterly — an untested backup is a hope.
