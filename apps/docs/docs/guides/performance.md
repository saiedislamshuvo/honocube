# Performance & Index Guidance

Honocube's kernel imposes no schema, which also means it creates no
indexes on your resource tables. The list, filter, aggregate, and
workflow queries the kernel generates are only as fast as the indexes
you declare. This page lists the composite indexes that match the
query shapes Honocube actually emits, so a tenant-scoped list stays an
index seek instead of a table scan as your tables grow.

In Honocube's own local benchmarking, adding the tenant-first composite
index below made tenant-scoped list queries roughly **28–33× faster**
than the same queries without it. Treat that as a directional signal,
not a promise: your gain depends on table size, tenant cardinality,
and how selective the filter is.

## Recommended indexes by query shape

Column order matters: equality columns first (tenant, then exact-match
filters), the sort/range column last.

### Tenant-scoped list, sorted

Every multi-tenant list filters by tenant and orders by the sort field
(default `created_at` descending):

```sql
CREATE INDEX orders_tenant_created_idx
  ON orders (tenant_id, created_at);
```

### Tenant + soft-delete + sort

With soft delete enabled, lists also exclude trashed rows. Put the
soft-delete column between tenant and sort so the index covers the
whole predicate:

```sql
CREATE INDEX orders_tenant_deleted_created_idx
  ON orders (tenant_id, deleted_at, created_at);
```

On PostgreSQL/SQLite a partial index is smaller and faster still:

```sql
CREATE INDEX orders_tenant_created_live_idx
  ON orders (tenant_id, created_at)
  WHERE deleted_at IS NULL;
```

### Tenant + filter + sort

For a field your UI filters on constantly (status, category, assignee),
extend the tenant index with the filter column before the sort column:

```sql
CREATE INDEX orders_tenant_status_created_idx
  ON orders (tenant_id, status, created_at);
```

One index per hot filter is usually enough; the tenant-only index above
remains the fallback for unfiltered lists. Do not index every filterable
field — each index taxes every write.

### Slug and other unique lookups

Detail routes and uniqueness checks look rows up by slug/code within a
tenant. Make that a unique composite so the lookup is a seek and the
database enforces uniqueness race-safely:

```sql
CREATE UNIQUE INDEX products_tenant_slug_unique
  ON products (tenant_id, slug);
```

For globally unique values (a domain, an email), index the column alone
— see the domains plugin's `tenant_domains_domain_unique`.

### Workflow state

State-machine transitions and "my pending approvals" queues filter by
tenant + state, often oldest-first:

```sql
CREATE INDEX orders_tenant_state_created_idx
  ON orders (tenant_id, status, created_at);
```

This is the same shape as tenant + filter + sort; if `status` is your
workflow column, one index serves both.

### Aggregates (covering indexes)

Aggregate endpoints group and sum within a tenant. A covering index —
group columns first, then the summed/averaged columns — lets the
database answer from the index without touching the table:

```sql
CREATE INDEX orders_tenant_status_total_idx
  ON orders (tenant_id, status, total);
```

:::warning Naive indexes can hurt aggregates
An index that helps a filtered list can make an aggregate *slower*: if
the planner picks a narrow index for a query that must visit most of
the tenant's rows anyway, it pays random row lookups on top of the
index scan, where a sequential scan would have been cheaper. This is
most likely with low-cardinality filter columns (a boolean, a status
with two values) on tables where one tenant owns most rows. Before
adding an index for an aggregate, check the query plan
(`EXPLAIN` / `EXPLAIN QUERY PLAN`) with production-like data volumes,
and prefer a covering index that includes the aggregated columns so no
row lookups are needed at all.
:::

### Relations (foreign keys)

Relation expansion and relation filters join on the foreign key.
PostgreSQL and SQLite do **not** index foreign keys automatically
(MySQL/InnoDB does), so declare them:

```sql
CREATE INDEX order_items_order_idx ON order_items (order_id);
-- Tenant-scoped relation lists:
CREATE INDEX order_items_tenant_order_idx
  ON order_items (tenant_id, order_id);
```

## Plugin tables

The table-owning plugins (webhooks, notifications, automation, audit,
metadata, email, media, domains) ship these indexes in their
schema factories (`declare*Table`), the checked-in
`schema/<dialect>.sql`, and the [feature-tables gists](./feature-tables.md) — for example
`webhook_outboxes_status_retry_idx (status, next_retry_at)` for the
due-work poll and `notifications_tenant_recipient_read_created_idx
(tenant_id, recipient_id, read, created_at)` for the per-user inbox
list and unread count.
If you created plugin tables before these indexes existed, add them
with your migration tool; existing tables are not altered for you.

## Dialect caveats

- **MySQL has no partial indexes.** The `WHERE deleted_at IS NULL`
  form above does not exist there; use the full composite
  `(tenant_id, deleted_at, created_at)` instead. MySQL also has no
  `CREATE INDEX IF NOT EXISTS` — declare indexes inline in
  `CREATE TABLE` or guard them in your migration.
- **Boolean/low-cardinality columns** only pay off inside a composite
  after a selective column (tenant, resource), never as a standalone
  index.
- **Index names** in the plugin factories are derived from the table
  name (`<table>_tenant_..._idx`), so renamed tables get matching
  index names. MySQL index names are per-table; PostgreSQL/SQLite
  names are schema-wide, which the table prefix keeps collision-free.

## What is not automated (yet)

There is currently no `indexGuidance()` generation API: Honocube does
not inspect your resources and emit index DDL for you. The shape and
enforcement of such an API (advisory output vs. generated migrations)
is still an open design decision, so for now this page is the guidance
and your migration tool is the enforcement. The plugin tables are the
exception — their indexes are declared in the shipped factories and
SQL, as described above.

## Workers + D1: sequential queries are round trips

See [Deploy on Cloudflare Workers + D1](./deploy-cloudflare-workers-d1.md#10-performance-defaults-query-count-is-latency):
join membership/permission loads into one query, cache them briefly
with `cacheAuthLoader`, enable the Better Auth cookie cache, batch
dashboard aggregates with `db.batch`, turn on Smart Placement, and
create the D1 database in your users' region.
