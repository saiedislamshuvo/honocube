# Searching & Filtering

Honocube provides a powerful and flexible system for querying your resources through the `list` endpoint.

## Global Search

Enable full-text search by specifying which fields and relations should be searchable.

```typescript
export const productsResource = defineResource({
  name: "products",
  // ...
  search: {
    fields: ["title", "description", "sku"],
    relations: ["category", "tags"],
  },
});
```

### Usage
Send a `q` parameter in the query string:
`GET /products?q=iphone`

Honocube will perform an `OR` search across all specified local fields and related table fields.

Search is case-insensitive on every dialect (PostgreSQL uses `ILIKE`).
Strategies are dialect-bound and validated: `fts5` is SQLite/D1 only,
`tsvector` PostgreSQL only, and `fulltext` MySQL only
(`MATCH ... AGAINST ... IN BOOLEAN MODE` over a `FULLTEXT` index whose
columns match `search.fields` exactly). An explicit strategy on the
wrong dialect refuses loudly at startup/first use — it never silently
degrades to LIKE. With `strategy: "auto"` (the default), the dialect's
full-text engine is used only when its backing structure is declared
(`search.virtualTable`, `search.tsvector`, or `search.fulltext: true`
for MySQL); otherwise search falls back to LIKE.

## Filtering

You can enable strict filtering on specific fields.

```typescript
export const productsResource = defineResource({
  name: "products",
  // ...
  filter: {
    allow: ["price", "status", "categoryId"],
  },
});
```

### Direct Filters
`GET /products?status=active&categoryId=5`

### Comparison Operators
Honocube supports advanced comparison operators using double-underscores:

- `__gte`: Greater than or equal to
- `__lte`: Less than or equal to
- `__gt`: Greater than
- `__lt`: Less than
- `__like`: SQL LIKE (e.g., `%value%`)

**Example:**
`GET /products?price__gte=100&price__lte=500`

## Sorting

Specify the default sort order for the resource.

```typescript
export const productsResource = defineResource({
  name: "products",
  // ...
  defaultSort: (cols, { desc }) => [desc(cols.createdAt)],
});
```

### Custom Sorting
`GET /products?sort=price&order=desc`

## Pagination

Pagination is enabled by default for all `list` endpoints.

```typescript
export const productsResource = defineResource({
  name: "products",
  // ...
  pagination: {
    defaultLimit: 20,
  },
});
```

### Usage
`GET /products?page=2&limit=50`

The response will include a `meta` object with total counts and page information.

```json
{
  "success": true,
  "data": [{ "id": 1, "name": "Keyboard" }],
  "meta": {
    "total": 150,
    "page": 2,
    "limit": 50,
    "totalPages": 3
  }
}
```

### Validating the Pagination Inputs

`page` and `limit` must be whole numbers. `page` is at least `1`, and `limit` is at least `1`.
A malformed value is refused with a `400` instead of being repaired, because a limit of `0`
makes the number of pages infinite and a negative limit is read by some drivers as "no limit" —
the endpoint would answer with every row.

```json
{
  "success": false,
  "error": {
    "code": "INVALID_PAGINATION",
    "message": "Invalid 'limit': expected an integer between 1 and 100, got -1.",
    "details": { "limit": -1, "maxLimit": 100 }
  }
}
```

A `limit` **above** the maximum is not an error — it is capped at `maxLimit` (100 by default),
which is what protects the database from oversized queries.

## Rebuilding full-text indexes after upgrades or config changes

:::warning
Query-time filtering does not purge an existing index. If an FTS5
virtual table, a precomputed PostgreSQL `tsvector` column, or a MySQL
full-text index was built while a field was searchable — or before an
upgrade that tightened which fields a caller may search — the index
can still contain values from fields that are now hidden or
FLAC-denied for some callers. Honocube restricts matching to the
columns the caller may search, but the denied terms remain in the
index itself (visible to anyone with database access, and a leak risk
if the index is ever queried without that restriction).
:::

**Rebuild the index** after upgrading Honocube and after any change to
`search.fields`, `hidden`, or field read rules:

- **SQLite/D1 FTS5:** drop and recreate the virtual table with only the
  currently searchable columns, then repopulate it from the source
  table (for an external-content table, `INSERT INTO <fts>(<fts>)
  VALUES('rebuild')` re-reads the content table — but only after the
  virtual table definition itself no longer declares the denied
  columns).
- **PostgreSQL tsvector:** recompute the stored `search_vector` for
  every row from the currently searchable fields and `REINDEX` the GIN
  index.
- **MySQL full-text:** drop and recreate the `FULLTEXT` index over the
  currently searchable columns.

Caveats for externally managed sync:

- With `virtualTable.sync: "triggers"` (or your own triggers/jobs
  maintaining a tsvector column), Honocube cannot see or fix what the
  triggers write. Audit the trigger definitions whenever searchable
  fields or field permissions change — a trigger that still copies a
  denied column re-populates the index on the next write, undoing a
  rebuild.
- External-content FTS5 tables store no copy of the text but index
  whatever columns they declare; removing a column from
  `search.fields` does not remove it from the virtual table.
- There is deliberately no automatic rebuild helper: index DDL is
  deployment-owned schema, so the rebuild belongs in your migration,
  next to the config change that requires it.

Next, learn how to [Assemble your API](./api-gateway.md).
