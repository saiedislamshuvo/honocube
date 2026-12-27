---
title: Feature Tables (Ports, Gists, Adapters)
---

import KernelTableGists from './_kernel-table-gists.md';
import AuditTableGists from './_audit-table-gists.md';
import WebhooksTableGists from './_webhooks-table-gists.md';
import MetadataTableGists from './_metadata-table-gists.md';
import NotificationsTableGists from './_notifications-table-gists.md';
import AutomationTableGists from './_automation-table-gists.md';
import MediaTableGists from './_media-table-gists.md';
import EmailTableGists from './_email-table-gists.md';
import DomainsTableGists from './_domains-table-gists.md';
import CurrencyTableGists from './_currency-table-gists.md';

# Feature tables: ports, gists, adapters

Honocube's kernel owns **no schema by default**, and no feature creates
tables behind your back — there is no runtime DDL anywhere. When a
feature needs a table (idempotency, naming counters, audit logs, …),
it follows one pattern, modelled on Better Auth:

:::warning Unreleased main
These docs describe the current `main` branch, which is **not yet
published**. npm `latest` for `@honocube/api` is **2.0.2**, and the
other `@honocube/*` packages and APIs described here are not yet on
npm — install commands will not fetch the code these pages describe
until the next release. To try `main`, clone the monorepo and use
the workspace packages; expect breaking changes before release.
:::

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

MySQL instant columns in the gists are `datetime(3)`, never
`timestamp`: the canonical value is a UTC ISO instant, and MySQL
`TIMESTAMP` converts through the session time zone, caps at 2038,
and drops milliseconds without fractional-seconds precision.
`DATETIME(3)` stores the UTC wall time, millisecond-exact. If you
created a table from an earlier gist with `timestamp` columns,
migrate them (`ALTER TABLE ... MODIFY col datetime(3)`) under a
UTC session (`SET time_zone = '+00:00'`) so stored instants keep
their meaning.

Naming: every Honocube-owned table is plural and carries **no prefix
by default** — no brand is forced into your database
(`idempotency_keys`, `naming_counters`, `write_guards`,
`audit_logs`, `notifications`, `webhook_outboxes`, `settings`, …;
per-resource metadata tables stay `<resource>_metadatas`). If you want
system tables grouped, set an optional prefix and apply it
consistently: `tablePrefix: "app_"` on the app config (kernel
defaults) and `declareAuditTable({ tablePrefix: "app_" })` /
the same `tablePrefix` option on each plugin factory and store.
Explicit table names/objects you pass are never renamed unless you
also give a prefix there.

> **Migration (clean break, no backward compatibility):** rename
> `honocube_idempotency` → `idempotency_keys`,
> `honocube_naming_counter` → `naming_counters`,
> `honocube_write_guard` → `write_guards`, and
> `webhook_outbox` → `webhook_outboxes` in your migrations
> (indexes/constraints follow the new names), or pass your existing
> table name/object explicitly to the factory/store — adapter mapping
> keeps custom tables working without a rename.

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

Every table-owning plugin follows the full pattern: typed port,
gist per dialect below, typed reference adapter with column
mapping, explicit store choice (no implicit in-memory default —
memory stores/managers are a deliberate dev/test choice, passed
explicitly). Two-store plugins (notifications, automation,
currency) require both stores; domains requires a store or an
explicit manager.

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

### Bring your own table: column mapping, end to end

An existing table with different property names — or different
storage shapes — needs no fork and no port implementation. Say
your PostgreSQL audit table predates Honocube: the tenant column
is `org_id`, the timestamp is epoch milliseconds in a `bigint`,
and the JSON payloads already live in `jsonb`:

```typescript
import { bigint, jsonb, pgTable, text } from "drizzle-orm/pg-core";

// Your table, exactly as it already exists in your schema.
export const legacyAuditLogs = pgTable("legacy_audit_logs", {
  id: text("id").primaryKey(),
  resource: text("resource").notNull(),
  recordId: text("record_id").notNull(),
  action: text("action").notNull(),
  actorId: text("actor_id"),
  impersonatorId: text("impersonator_id"),
  origin: text("origin"),
  orgId: text("org_id"),
  diff: jsonb("diff"),
  oldData: jsonb("old_data"),
  newData: jsonb("new_data"),
  metadata: jsonb("metadata"),
  ip: text("ip"),
  userAgent: text("user_agent"),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
```

Map the canonical fields onto your JS property names with
`columns`, and bridge the one storage-shape difference (epoch ms
vs the port's ISO timestamp) with a `transforms` pair. The
`jsonb` fields need nothing — the adapter shapes JSON by the
declared column:

```typescript
import { createAuditPlugin } from "@honocube/audit";
import { createDrizzleAuditLogStore } from "@honocube/audit/drizzle";

const auditPlugin = createAuditPlugin({
  store: createDrizzleAuditLogStore({
    db,
    table: legacyAuditLogs,
    columns: { tenantId: "orgId", source: "origin", timestamp: "createdAt" },
    transforms: {
      timestamp: {
        toDb: (iso: string) => Date.parse(iso),
        fromDb: (epochMs: number) => new Date(epochMs).toISOString(),
      },
    },
  }),
  authorize: (c, appContext) => appContext.user?.role === "admin",
});
```

Rules of the mapping, same for every adapter on this page:

- `columns` maps canonical field → **JS property name** on your
  table object (not the SQL column name). Unmapped fields use
  their canonical name.
- Construction fails fast — not at first query — when a required
  field has no column, a mapping points at a missing property, or
  two fields map to the same property.
- `transforms` are per-field `toDb`/`fromDb` pairs for storage
  shapes the adapter cannot shape by column type alone (epoch ms,
  `0`/`1` booleans, JSON text in a plain text column).
- Tenant scoping is unchanged: the mapped tenant column is what
  every read/write is scoped by, so a BYO table keeps the same
  fail-closed isolation as the gist table.
- Wire it end to end in your own app: factory table + gist
  migration + typed store + plugin.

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

### Metadata (`@honocube/metadata`)

Two tables: the `metadata_definitions` table and one values
table per metadata-enabled resource, named by you after the resource
(the gist shows `purchase_order_metadatas` — rename it, one per
resource). Both stores (`definitions`, and one `values` store per
resource) are required and explicit; `metadata: true` on a resource
without its value store fails assembly (and a store for a resource
without `metadata: true` fails too). Definitions are one per
(tenant, resource, name): `tenant_id ''` is shared (or plain when
tenancy is not enabled), a tenant's own definition shadows the
shared field for that tenant only; values are tenant-scoped —
one row per (record, tenant) with `tenant_id` `NOT NULL` and `''`
as the sentinel for unstamped rows so the unique index covers them. `defaultValue` is JSON-encoded so its type
round-trips (number `12`, string `"5"`, boolean, object); `values`
is native `jsonb`/`json` on PostgreSQL/MySQL and JSON text on
SQLite/D1. See the [metadata guide](./metadata.md) for the full
cookbook, column mapping, and the custom-fields migration note.
The `settings` table (opt-in, `declareSettingsTable`) is the tenant
singleton: one JSON-encoded value per `(tenant_id, key)` — company
facts like `baseCurrency` and timezone. Tenant scope exists only
when tenancy is enabled; single mode uses the `tenant_id ''` bucket
and no tenant argument. `createSettingsService` /
`createSettingsPlugin` (`/settings`, `/settings/:key`) live in this
package; other packages read settings through the contracts
`SettingsService` interface only.

<MetadataTableGists />

### Notifications (`@honocube/notifications`)

Both stores (`store`, `ruleStore`) and a `resolveRecipients`
function are required, on the plugin and the engine. Notifications
are per-user: `recipient_id` is required and inbox routes only
touch the signed-in user's rows; rules carry an `audience`
(one user / a role / everyone) resolved through your user table.
Channels are `in_app` and `email` only. JSON fields (`data`,
`conditions`, `audience`, `template`, `channels`) are native
`jsonb`/`json` values on PostgreSQL/MySQL
and JSON text on SQLite/D1; `created_at` is epoch milliseconds
(`bigint` on PostgreSQL/MySQL — a 32-bit integer would overflow).

<NotificationsTableGists />

### Automation (`@honocube/automation`)

Both stores (`ruleStore`, `runStore`) are required, on the plugin
and the engine. `conditions`/`actions`/`action_details` follow the
same JSON rule; the run `timestamp` is epoch milliseconds
(`bigint` on PostgreSQL/MySQL).

<AutomationTableGists />

### Media (`@honocube/media`)

`size` is a byte count (`bigint` on PostgreSQL/MySQL — files pass
2 GiB); `created_at`/`updated_at` are timestamps shaped per column.
`storage_key` is the tenant-prefixed object key in your storage
adapter (S3/R2/local); `is_private` assets download through a signed
URL, never a public one. There is no attachments table yet:
`collection`/`record_id` carry the record link.

<MediaTableGists />

### Email (`@honocube/email`)

`translations`/`tokens` follow the JSON rule; `created_at`/
`updated_at` are epoch milliseconds (`bigint` on
PostgreSQL/MySQL). `layout_id` is an **external reference** to an
operator-owned layout — there is no layouts table and the id is
never validated; resolve it in your render path or pass
`defaultLayout`. There is no sent-email log table.

<EmailTableGists />

### Domains (`@honocube/domains`)

One of `store` or `manager` is required. The unique index on the
normalized `domain` is the race-safe conflict backstop — dedupe
existing rows before adding it. The store port is
trusted/operator-level by design (no tenant scope: host resolution
needs the full registry before any tenant is known); tenant
enforcement lives in the manager and plugin routes, so never
expose a store to tenant code. The persistent manager resolves
hosts from a hydrated snapshot — other instances' writes appear
after `hydrate()`.

<DomainsTableGists />

### Currency (`@honocube/currency`)

`manager`, or both `store` and `rateStore`, is required (plus the
`scope: "global"` acknowledgement — currencies and rates are
platform-global; a company's base currency is its own tenant
setting, see below). Rates are **dated** (`effective_date`,
`YYYY-MM-DD`, part of the primary key): lookup for a date uses the
latest rate on or before it, so today's rate never rewrites a past
transaction. Rates come from a platform admin (`setRate` / the
routes) or a provider job (`createCurrencyRateRefreshJob`, your API
key in your secret) — Honocube ships none. Store
`manager.snapshot(amount, currency, { date, scope })` on the
transaction row (`currency`, `exchangeRate`, `baseAmount`,
`rateDate`, `rateSource`) and history never changes. Rates are exact decimals everywhere:
`numeric`/`decimal(20, 10)` on PostgreSQL/MySQL and decimal `text`
on SQLite/D1, which has no exact decimal type (never `real` — that
is binary-float storage); the port boundary is `DecimalString`.
SQLite tables created from the older gist have `real` rate columns:
recreate `exchange_rates` from the current gist (clean break, no
migration shipped). One base currency is
enforced by a partial unique index on PostgreSQL/SQLite —
**check your table** if you ran older shipped SQL: clear duplicate
`is_base` rows, then add the index from the gist. MySQL has no
partial indexes; there the transactional `setBaseCurrency` is the
guard.

<CurrencyTableGists />
