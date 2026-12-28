# @honocube/api

Honocube is a lightweight, type-safe resource framework built on top of [Hono](https://hono.dev/) and [Drizzle ORM](https://orm.drizzle.team/). It allows you to rapidly build production-ready RESTful APIs with zero boilerplate while maintaining full control over your business logic.

> **Unreleased main:** this README describes current `main`, not
> yet published. npm `latest` for `@honocube/api` is **2.0.2** and
> may differ from what is documented here. Clone the monorepo and
> use the workspace package to try `main`; expect breaking changes
> before the next release.

---

## Key Features

- **🔋 Battery-Included CRUD:** Automatic `list`, `detail`, `create`, `update`, `delete`, and atomic batch endpoints.
- **🛡️ End-to-End Type Safety:** Deep TypeScript inference with Standard Schema (Zod, Valibot, ArkType) and Hono `hc` RPC client support.
- **📖 Built-in OpenAPI 3.1 & self-contained Docs:** Zero-dependency, zero-memory lazy schema generator (`/openapi.json`) and documentation UI (`/docs`, no CDN; self-host Scalar via `docs.scriptUrl`).
- **⚡ Keyset & Cursor Pagination:** O(1) seeking with composite tie-breakers, bidirectional navigation, and drift protection.
- **🔁 Mutation Idempotency:** Payload fingerprinting, atomic concurrency lock resolution, and replay with `Idempotency-Key`.
- **🛡️ Rate Limiting:** Sliding window counter with standard RFC 6585 headers (`RateLimit-*`, `Retry-After`); the default store is process-local — pass a shared store for multi-instance deployments (see fail-fast defaults).
- **📊 Analytics & Aggregations:** Dynamic metrics (`count`, `sum`, `avg`, `min`, `max`), grouping, and date-histogram bucketing.
- **🔀 Workflows & State Machines:** Declarative state transitions, role gating, and locked document protection.
- **📝 Audit Trail & Webhook Outbox:** Automated field-level diff tracking and HMAC-signed transactional outbox webhooks.
- **🏢 Multi-Tenancy & FLAC/RBAC:** Tenant scoping, Field-Level Access Control, and Row-Level Security.

---

## Quick Start

This quickstart is executed by `tests/docs/quickstart.test.ts` (the snippet
below is extracted from this file), so what you copy is what was verified:
`POST /posts` → 201, `GET /posts` → 200, `GET /posts/aggregate` → 200,
`GET /docs` → 200.

### 1. Installation

```bash
npm install @honocube/api hono drizzle-orm zod @libsql/client
```

`hono` and `drizzle-orm` are peer dependencies (your copy runs); `zod` is an
optional peer used by the validator below; `@libsql/client` is the database
driver for this example — swap in your own Drizzle driver (PostgreSQL,
MySQL, D1, …) and matching dialect.

### 2. Define the table, resource, and API

```typescript
// honocube-quickstart
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { createApp, createDrizzleAdapter } from "@honocube/api";

// 1. Database. ":memory:" keeps the demo self-contained; use
//    "file:./dev.db" or a Turso/libSQL URL to persist data.
const client = createClient({ url: process.env.DATABASE_URL ?? ":memory:" });
const db = drizzle(client);

// 2. Table. Honocube imposes no schema — you own the DDL/migrations.
export const posts = sqliteTable("posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  content: text("content"),
});
await client.execute(`
  CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    content TEXT
  )
`);

// 3. App. Declare your runtime: in-memory defaults (rate limit,
//    idempotency, event bus) are correct on one
//    long-lived process and throw at startup under "workers" /
//    "node-multi" unless you pass shared stores — see
//    "Fail-fast defaults" below. Forwarded headers are ignored
//    unless you set trustProxy: true behind a proxy that
//    overwrites x-forwarded-* headers.
const app = createApp({
  adapter: createDrizzleAdapter(db, { dialect: "sqlite" }),
  runtime: "node-single",
});

// 4. Resource. Access is fail-closed: with no roles/permissions/
//    authorize policy a resource denies everything, so the demo
//    opts in explicitly. WARNING: public: true means anyone can
//    read and write — demo only, never ship it on real data.
//    "aggregate" is an opt-in method; config alone mounts nothing.
const postsResource = app.defineResource({
  name: "posts",
  table: posts,
  public: true,
  methods: ["list", "detail", "create", "update", "delete", "aggregate"],
  aggregate: { enabled: true },
  validator: z.object({
    title: z.string().min(3),
    content: z.string().optional(),
  }),
});

// 5. API + docs. Docs are fail-closed too: public: true serves
//    /docs and /openapi.json to anyone (demo only); otherwise pass
//    docs.authorize. export default is the Workers shape; on Node,
//    serve it with @hono/node-server: serve({ fetch: api.fetch }).
const api = app.defineApi(
  { posts: postsResource },
  {
    docs: {
      public: true,
      path: "/docs",
      specPath: "/openapi.json",
      title: "My Application API",
      version: "1.0.0",
    },
  }
);

export default api;
```

Try it (once served on port 3000):

```bash
curl -X POST localhost:3000/posts -H 'content-type: application/json' \
  -d '{"title":"Hello","content":"First post"}'        # 201
curl localhost:3000/posts                              # 200 list
curl 'localhost:3000/posts/aggregate?metrics=count'    # 200 aggregate
open localhost:3000/docs                               # interactive docs
```

Semantics worth knowing before you build on this:

- **Fail-closed access.** Resources and docs deny by default; `public: true`
  is the explicit demo opt-out. Real apps set `roles` / `permissions` /
  `authorize` and wire `auth.can` (see the multi-tenancy & RBAC guide).
- **`trustProxy` defaults to `false`.** `x-forwarded-host` /
  `x-forwarded-for` are honoured only when you declare a trusted proxy;
  otherwise any client could spoof another tenant's host.
- **Fail-fast state defaults.** Declare `runtime`; implicit in-memory
  stores throw at startup on `workers` / `node-multi` (below).
- **Naming series need their counter table.** The quickstart uses none.
  If you add `namingSeries`, create `naming_counters` first
  (DDL + seeding under "Atomicity" below) — allocation fails loudly
  without it; there is no silent scan fallback.
- **Realtime events are ids-only.** SSE subscribers receive
  `{ type, resource, ids, … }` and refetch through the normal
  list/detail policy, so field permissions are never bypassed by a
  writer's view of a record.

### 3. Type-Safe Client via Hono RPC (`hc`)

```typescript
import { hc } from "hono/client";
import type api from "./server";

const client = hc<typeof api>("http://localhost:3000");

// Fully typed queries, inputs, and response models:
const res = await client.posts.$get({ query: { limit: "10" } });
const json = await res.json();
console.log(json.data); // Post[]
```

---

## Peer Dependencies

As of v2.0.0, `@honocube/api` declares Hono, Zod, and Drizzle ORM as **peer dependencies**, ensuring that your application's single copy runs with zero duplicate class collisions:

| Package | Peer range | Notes |
| :--- | :--- | :--- |
| `hono` | `>=4.0.0` | Web framework and routing engine. |
| `drizzle-orm` | `>=0.45.0` | ORM tables and database dialect adapter. |
| `zod` | `^4.0.0` | **Optional.** Used only if your resource validators use Zod. |

---

## Documentation

For guides, concepts, and recipes, visit [honocube.com](https://honocube.com) or explore [`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs).
Deployment guides: [Cloudflare Workers + D1](https://honocube.com/docs/guides/deploy-cloudflare-workers-d1)
and [VPS with Node](https://honocube.com/docs/guides/deploy-vps-node) — wire them into your own app.

---

## Atomicity (write guard + naming counter)

Compare-and-swap writes (version/workflow/scope-predicated update, delete
and restore) are atomic or loudly refused — never "409 after row 1
already committed". On drivers with interactive transactions they run in
a real transaction. On batch-only drivers (Cloudflare D1, neon-http)
they need the write-guard table, declared with
`atomicity: { writeGuard: true }` in `createApp`; without it those
writes are refused with `ATOMIC_BATCH_GUARD_REQUIRED` before anything
is prepared.

### Transactional posting (`transactionalAfterTransition`)

`workflow.hooks.transactionalAfterTransition(transition, record, c, tx, appContext)`
is the atomic posting seam: it runs **inside the real interactive
transaction**, after the transition update, relation sync, cascade
and outbox persistence, before commit. Read children and write
posting rows through `tx`; throwing rolls back status/version,
relations/cascade, posting rows and the outbox entry, and no
audit/event/`afterTransition` post-commit effect fires.
Batch-transition runs every unit and hook in one transaction.
`afterTransition` is unchanged — post-commit, non-transactional.
The hook is never called for a dry run, and route selection forces
a real transaction for transition units whatever the configured
strategy (`batch`/`none`/`transaction`) or write-guard setting.

**D1 stance, loudly:** batch-only drivers (Cloudflare D1,
neon-http, sqlite-proxy) and synchronous drivers (better-sqlite3,
bun-sqlite, sql-js) have no interactive async transaction to post
inside. A transition on a resource with this hook configured is
refused **before prepare** — before any hook runs or naming number
is consumed — with `500 TRANSACTIONAL_TRANSITION_UNSUPPORTED`.
Honocube does not pretend transactional posting works on D1: the
write-guard table makes the compare-and-swap atomic there but
cannot run imperative posting logic between statements. A
statement-enlistment variant (the hook returns statements for the
driver batch) is a design discussion, not built. Use libSQL,
PostgreSQL or MySQL for posting resources, or post from
`afterTransition`/outbox consumers and accept non-atomicity.
Non-transition writes on the same resource keep normal routing.

Naming series allocate from an atomic counter table keyed by
(tenant, series) — concurrent creates never duplicate a number (gaps
after a failed write are possible; reuse is not). A missing table
fails loudly; there is no silent scan fallback (the legacy scan is an
explicit `legacyScan: true` opt-in and warns). Date tokens use the
tenant timezone (`namingSeries.timezone` / tenancy `timezone`),
falling back to UTC.

Create both tables with the exported schema factories
(`declareSqliteWriteGuardTable`, `declarePostgresNamingCounterTable`,
`declareMysqlWriteGuardTable`, …) in your migrations, or equivalent DDL:

```sql
-- SQLite / D1 (PostgreSQL: same shapes, BIGINT counter value;
-- MySQL: VARCHAR(191) keys, BIGINT value, same CHECK)
CREATE TABLE write_guards (
  id TEXT PRIMARY KEY,
  ok INTEGER NOT NULL CHECK (ok = 1)
);
CREATE TABLE naming_counters (
  tenant_id TEXT NOT NULL DEFAULT '',
  series TEXT NOT NULL,
  value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, series)
);
```

Before upgrading an existing series, seed the counter from the numeric
maximum already issued — **including soft-deleted/trashed rows** — so
numbers are never reused:

```sql
SELECT MAX(CAST(substr(code, 5) AS INTEGER)) FROM invoices; -- incl. trashed
```

then raise the floor with the seed helper (it never lowers a counter):

```ts
import { seedSqliteNamingCounter } from "@honocube/api";
await seedSqliteNamingCounter(adapter, { tenantId: "", series: "INV-", value: 1041 });
```

Idempotency keys use an atomic claim (`claim`/`complete`/`release` on
the storage port), re-authorize before replay, and cache 2xx responses
only. Shared stores ship for every dialect
(`createSqliteIdempotencyStorage` / `createPostgresIdempotencyStorage`
/ `createMysqlIdempotencyStorage` + their `declare*IdempotencyTable`
factories, see "Idempotency storage" below). A legacy get/set-only storage throws
at startup unless `idempotency.allowLegacyStorage: true` is set
explicitly.

## Fail-fast defaults (runtime / memory stores)

Several concerns can run on process-local state: the rate-limit store,
idempotency storage, and the realtime event bus — plus plugin stores
(automation, metadata, email, media, notifications, webhooks,
currency, domains) when you explicitly choose a memory store;
table-owning plugins require an explicit store, never an implicit
default. That is correct on one long-lived process and
silently wrong on Cloudflare Workers (one map per isolate) or behind
multiple Node instances (one map per instance, lost on restart).

Honocube does not sniff the runtime — declare it:

```ts
const app = createApp({
  adapter,
  runtime: "workers", // "node-single" | "node-multi" | "workers"
  // state: { memoryStores: "allow" }, // explicit opt-out, see below
});
```

- **Undeclared runtime:** warn once per concern with a stable code
  (`HONOCUBE_MEMORY_STORE_RATE_LIMIT`, `..._IDEMPOTENCY`,
  `..._EVENT_BUS`, `..._WEBHOOKS_OUTBOX_STORE`, …), never throw.
  Existing deployments keep working.
- **`runtime: "node-single"`:** in-memory defaults are correct and
  silent.
- **`runtime: "workers"` / `"node-multi"`:** an *implicit* in-memory
  default (no store was passed) **throws at startup**, naming the
  concern and the opt-out. An *explicitly passed* memory store
  (`createMemoryRateLimitStore()`, `createEventBus()`, a plugin's
  `createMemory*Store()`, …) is a deliberate choice: allowed, with a
  warning. Untagged custom stores are assumed shared/persistent.
- **`state: { memoryStores: "allow" }`** opts out explicitly (no
  warning, no throw). `"warn"` downgrades throws to warnings;
  `"throw"` refuses any memory store on any runtime.
- **`strategy: "none"`** (non-atomic writes) warns on every runtime
  and throws under `workers`/`node-multi` unless
  `memoryStores: "allow"` accepts the risk explicitly.

The app-level `runtime`/`state` are threaded to plugins through
`PluginContext`; each plugin factory also accepts `runtime`/`state`
for standalone use. The audit plugin already required an explicit
store — that is the precedent the other factories now follow when a
multi-instance runtime is declared.

### D1 nested creates

D1 batches atomically but has no interactive transaction
(`capabilities().interactiveTransaction === false`). A nested create
(parent + relation children, or a create whose outbox entry needs the
generated id) **without a client-generated `id`** is refused before
anything is prepared — no partial write, no naming-series number
consumed — with `500 D1_NESTED_TRANSACTION_UNSUPPORTED`. Supply a
client-generated UUID as `id` (parent and children then run as one D1
batch), split the create into separate calls, or use a driver with
interactive transactions such as libSQL.

### Idempotency storage (shipped stores for every dialect + reference SQL)

The implicit default is in-memory and therefore fails fast under
`workers`/`node-multi` when idempotency is enabled. For shared
deployments a store ships in the box for every dialect —
`createSqliteIdempotencyStorage` (SQLite/D1),
`createPostgresIdempotencyStorage`, `createMysqlIdempotencyStorage`,
each with its `declare*IdempotencyTable` factory and a copy-paste
gist (Drizzle definition + SQL) in the
[feature-tables guide](https://honocube.com/docs/guides/feature-tables).
The SQLite/D1 store implements the atomic
`claim`/`complete`/`release` port over one table, so two instances (or
Workers isolates) sharing a database cannot both execute the same key.
Create the table with the exported schema factory in your migrations
(`declareSqliteIdempotencyTable`, optionally with a custom name) or the
DDL below, then pass the store explicitly:

```ts
import { createApp, createSqliteIdempotencyStorage } from "@honocube/api";

const app = createApp({
  adapter,
  runtime: "workers", // or "node-multi"
  idempotency: {
    enabled: true,
    storage: createSqliteIdempotencyStorage(adapter),
  },
});
```

The executor may be a Honocube adapter, a Drizzle SQLite db, a
D1-shaped binding (`prepare(sql).bind(...params).all()` — e.g. a
Cloudflare D1 handle), or a getter returning one of those. A custom
table name is `createSqliteIdempotencyStorage(adapter, { table: "…" })`
(plain SQL identifier; declare the same name in your migrations). The
store never creates the table itself and has no in-memory fallback: a
missing table fails loudly on first use. Run
`storage.cleanupExpired()` periodically to bound table growth.

Semantics: `claim` is one atomic upsert that inserts fresh or reclaims
only an expired row (`expires_at <= now` — an expired in-flight lease
or an expired completed record); otherwise the live record is returned
as `existing`. `complete` is owner-only (key + claim token + still
in-flight and unexpired) and caches 2xx only — a non-2xx response
releases the claim so the key can retry. `release` is owner-only and
in-flight-only, so a stale owner whose lease was reclaimed can neither
complete over nor delete the new owner's record. `get` hides expired
rows. Response headers/body are stored as JSON text; a string body
round-trips as a string, an object body as an object.

```sql
CREATE TABLE idempotency_keys (
  key TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  status TEXT NOT NULL,              -- 'in_flight' | 'completed'
  claim_token TEXT,
  response_status INTEGER,
  response_headers TEXT,             -- JSON text
  response_body TEXT,                -- JSON text (string bodies stay strings)
  created_at INTEGER NOT NULL,       -- epoch ms
  expires_at INTEGER NOT NULL        -- epoch ms; lease while in_flight, TTL once completed
);
CREATE INDEX idempotency_keys_expires_at_idx
  ON idempotency_keys (expires_at);
```

Implementing the `IdempotencyStorage` port yourself (another database,
Redis, …) remains supported — `claim`/`complete`/`release` must be
atomic compare-and-swap. Reference shape for SQLite/D1 (PostgreSQL:
same, with
`ON CONFLICT (key) DO UPDATE ... WHERE idempotency_keys.expires_at <= $now`):

```sql
-- claim(key, record): one atomic statement. A returned row means the
-- claim was acquired (fresh insert, or reclaim of an expired row);
-- no row means another live claim/completed record exists — SELECT it
-- and return it as `existing`.
INSERT INTO idempotency_keys
  (key, fingerprint, status, claim_token, created_at, expires_at)
VALUES (?, ?, 'in_flight', ?, ?, ?)
ON CONFLICT(key) DO UPDATE SET
  fingerprint = excluded.fingerprint,
  status = 'in_flight',
  claim_token = excluded.claim_token,
  response_status = NULL, response_headers = NULL, response_body = NULL,
  created_at = excluded.created_at,
  expires_at = excluded.expires_at
WHERE idempotency_keys.expires_at <= ?   -- :now
RETURNING key;

-- complete(key, claimToken, record): only the claim owner, only 2xx
-- (delete/release instead for non-2xx so retries can re-execute).
UPDATE idempotency_keys
SET status = 'completed', response_status = ?, response_headers = ?,
    response_body = ?, expires_at = ?
WHERE key = ? AND claim_token = ? AND status = 'in_flight'
  AND expires_at > ?;  -- :now; an expired lease no longer owns the key

-- release(key, claimToken): owner-only, in-flight only.
DELETE FROM idempotency_keys
WHERE key = ? AND claim_token = ? AND status = 'in_flight';

-- get(key): treat expired rows as absent.
SELECT * FROM idempotency_keys WHERE key = ? AND expires_at > ?; -- :now
```

Run a periodic `DELETE FROM idempotency_keys WHERE expires_at <= ?`
(or the shipped store's `cleanupExpired()`) to bound table growth. On
D1, `meta.changes` / the `RETURNING` row tells you whether the
claim/complete landed.

## Rate limit, observability, benchmarks & pooling

Rate limiting is opt-in (no `rateLimit` config = off), per-resource
override wins, `enabled: false` disables an inherited limit.
`keyBy: "ip" | "tenant" | "user" | "api-key" | "tenant-user"`
(default ip; api-key is hashed, never stored raw). Stores: memory
(single process), `createRedisRateLimiter` / Upstash (exact, Lua),
`createKvRateLimitStore` (Cloudflare KV, approximate — eventually
consistent), or your own `RateLimitStore`. No table by default.
429 responses carry `Retry-After` + `RateLimit-*` headers.

Observability is opt-in hooks, no vendor package:
`observability: { slowMs, onRequest, onSlowRequest, onError }`
emits structured `{ requestId, resource, method, path, status,
durationMs, slow }` and sets `x-request-id`; `onError` receives
the root-cause error behind every 5xx response (client-facing
bodies stay generic); `createMemoryMetrics()`
is a small in-memory sink. Absent config = no middleware.

Benchmark: `node scripts/benchmark.mjs --rows 10000 --concurrency 20`
(after `npm run build`) seeds and reports p50/p95/errors for
list/filtered/aggregate/create/batch-create. `--db
sqlite|postgres|mysql` picks the engine: SQLite libSQL in-memory by
default, PostgreSQL via PGlite (WASM, single connection) or
`HONOCUBE_PG_URL`, MySQL via `HONOCUBE_MYSQL_URL` (pooled); the
PostgreSQL/MySQL drivers are optional scratch installs, not
dependencies. Pooling recipes:
Postgres — one pool per process (`pg` Pool max ≈ 10–20, or PgBouncer
transaction mode for many instances; Workers use Hyperdrive/Neon
HTTP); MySQL — `mysql2` pool `connectionLimit` ≈ 10 per instance,
watch `max_connections` across instances; SQLite/D1 — no pool,
single writer, batch writes, index filter/sort columns. Size pools
by DB CPU, not app instances: total connections ≈ 2× DB cores is a
sane starting ceiling.

SQLite concurrency: SQLite has one writer, and a libSQL
`:memory:`/embedded client has one connection, which an open
interactive transaction holds exclusively — concurrent
updates/transitions used to fail with `TRANSACTION_ACTIVE` /
`SQLITE_BUSY` 500s. The Drizzle adapter therefore queues SQLite
operations within the process by default (reads in parallel,
batches and single writes one at a time alongside reads,
interactive transactions alone), shared across every adapter
wrapping the same client, and retries transient busy contention a
bounded number of times. Inside a transaction callback, write
through the `tx` adapter you were handed, never the root adapter.
`createDrizzleAdapter(db, { dialect: "sqlite", sqliteConcurrency:
"parallel" })` disables the queue — only when your driver truly
supports concurrent write transactions and you handle
`SQLITE_BUSY` yourself. The queue is per-process: several
processes sharing one SQLite file still contend at the file, so
enable WAL and a per-connection `busy_timeout` there (or run one
process). PostgreSQL/MySQL are never queued.


## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
