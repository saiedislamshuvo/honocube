---
title: Feature Tables (Ports, Gists, Adapters)
---

import KernelTableGists from './_kernel-table-gists.md';
import AuditTableGists from './_audit-table-gists.md';
import WebhooksTableGists from './_webhooks-table-gists.md';
import CustomFieldsTableGists from './_custom-fields-table-gists.md';

# Feature tables: ports, gists, adapters

Honocube's kernel owns **no schema by default**, and no feature creates
tables behind your back — there is no runtime DDL anywhere. When a
feature needs a table (idempotency, naming counters, audit logs, …),
it follows one pattern, modelled on Better Auth:

1. **Typed port** — a small interface in the feature package (or
   `@honocube/contracts` for kernel seams). Tenant scope is explicit on
   every method; there is no `any` in the signatures.
2. **Schema gist** — copy-paste Drizzle table definition plus matching
   SQL, per dialect (PostgreSQL / MySQL / SQLite-D1), side by side on
   this page. You add it to *your* schema and run *your* migration.
3. **Reference Drizzle adapter** — shipped, typed, and accepts *your*
   table object. A mismatched table is a compile error, not a runtime
   surprise.
4. **Column mapping** — if your existing table uses different JS
   property names, map them instead of implementing the whole port:

   ```ts
   const store = createPostgresIdempotencyStorage({
     db,
     table: myIdempotencyTable,
     columns: { key: "idemKey", expiresAt: "expiry" },
   });
   ```

   Optional per-field value transformers cover storage-shape
   differences (JSON text vs native JSON, epoch ms vs `Date`,
   boolean vs `0`/`1`).
5. **Explicit store choice** — no silent in-memory fallback. You pass
   the store you mean; memory stores exist only when you choose them
   explicitly (and are refused on multi-instance/workers deployments).

A **factory** (`declareSqliteIdempotencyTable()` and friends) is kept
as a convenience for declaring the same table in code. The gist and
the factory are generated from one source, so they cannot disagree —
if you rename a table or a column, edit your copy of the gist and map
the adapter to it; you own the table.

Naming: kernel tables keep the `honocube_` prefix
(`honocube_idempotency`, `honocube_naming_counter`,
`honocube_write_guard`); plugin tables use plain feature names
(`audit_logs`, `notifications`, …).

## Kernel tables

<KernelTableGists />

## Search structures

Full-text search assumes a backing structure you create in your
migration. Generate the DDL from the same table/field names your
resource declares with `searchGists({ table, fields })` (or
`fts5SearchGist` / `tsvectorSearchGist` / `fulltextSearchGist`), so
gist and config cannot drift. For a `posts` table searching `title`
and `body`:

**SQLite / D1 — FTS5** (standalone virtual table, kept in sync by
`sync: "hooks"`; FTS5 joins on the integer `rowid`, so the resource
needs an integer primary key — UUID/text-PK resources use
`strategy: "like"` or an integer surrogate):

```sql
CREATE VIRTUAL TABLE "posts_fts" USING fts5(
  "title", "body"
);
```

**PostgreSQL — tsvector** (generated column + GIN index; declare the
JS property name, `searchVector`, in config):

```sql
ALTER TABLE "posts" ADD COLUMN "search_vector" tsvector
  GENERATED ALWAYS AS (to_tsvector('english', coalesce("title", '') || ' ' || coalesce("body", ''))) STORED;
CREATE INDEX "posts_search_vector_idx" ON "posts" USING GIN ("search_vector");
```

**MySQL — FULLTEXT** (the index column list must match
`search.fields` exactly):

```sql
ALTER TABLE `posts` ADD FULLTEXT INDEX `ft_posts_search` (`title`, `body`);
```

## Vendor-only: cache, rate limiting, jobs

Three concerns deliberately have **no shipped SQL adapter and no
table** — they are vendor-port-only, like auth:

- **Cache** (`AppCache` port): back it with Redis, Cloudflare KV, or
  another TTL store. A SQL cache table would be slower than the
  database it fronts and adds write load to your primary.
- **Rate limiting** (`RateLimitStore` port): back it with Redis/KV
  (atomic increments are the point); `createRedisRateLimiter` ships
  for Redis-shaped clients. The in-memory store is an explicit
  single-node choice and is refused on multi-instance/workers
  deployments.
- **Background jobs**: there is no Honocube queue and no queue port.
  Call your queue directly (Cloudflare Queues, BullMQ, PgBoss, …)
  from hooks, or consume the transactional outbox
  (`OutboxStore` in `@honocube/contracts`, reference adapter in
  `@honocube/webhooks`) with your own dispatcher — that is the
  durable, tenant-stamped seam jobs should hang off.

## Plugin tables

Audit, webhooks and custom-fields follow the full pattern: typed
port, gist per dialect below, typed reference adapter with column
mapping, explicit store choice (no implicit in-memory default —
memory stores are a deliberate dev/test choice). The remaining
plugins (notifications, automation, media, email, domains, currency)
land here as each is converted; until then their READMEs document
their current schema factories.

Wiring is the same shape for each — declare (or copy) the table,
pass it with your `db` to the adapter, pass the store to the plugin:

```typescript
import { createAuditPlugin } from "@honocube/audit";
import { createDrizzleAuditLogStore } from "@honocube/audit/drizzle";
import { declareAuditTable } from "@honocube/audit/schema/postgres";

const auditPlugin = createAuditPlugin({
  store: createDrizzleAuditLogStore({ db, table: declareAuditTable() }),
  authorize: (c, appContext) => appContext.user?.role === "admin",
});
```

An existing table with different property names needs no fork —
map the canonical fields onto your properties (and use `transforms`
for differing storage shapes):

```typescript
const store = createDrizzleAuditLogStore({
  db,
  table: legacyAuditLogs,
  columns: { tenantId: "orgId", timestamp: "createdAt" },
});
```

### Audit (`@honocube/audit`)

JSON fields (`diff`, `oldData`, `newData`, `metadata`) are native
`jsonb`/`json` values on PostgreSQL/MySQL and JSON text on
SQLite/D1; the adapter shapes by the declared column and reads
legacy JSON-string rows tolerantly.

<AuditTableGists />

### Webhooks (`@honocube/webhooks`)

All three stores (`endpointStore`, `outboxStore`, `deliveryStore`)
are required. **Check your tables** if you ran older shipped
PostgreSQL/MySQL SQL: it was sqlite-derived (`attempt BOOLEAN` on
PostgreSQL, `TEXT PRIMARY KEY` on MySQL) and does not match the
factories — recreate or alter those columns to the gist shape.

<WebhooksTableGists />

### Custom fields (`@honocube/custom-fields`)

One definition per (collection, name, tenant), enforced by the
unique index in the gist; `tenant_id` is `NOT NULL` with `''` as the
sentinel for unstamped (legacy/global) definitions so the index
covers them. **Check your table** if you ran older shipped SQL:
backfill `tenant_id = ''` where NULL, make it NOT NULL, and add the
unique index. `defaultValue` is JSON-encoded so its type
round-trips (number `12`, string `"5"`, boolean, object).

<CustomFieldsTableGists />
