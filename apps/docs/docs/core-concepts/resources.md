# Resources

Resources are the heart of Honocube. A Resource represents a single entity in your system and maps directly to a database table.

## Defining a Resource

Use `defineResource` (returned from `createApp`) — see
[Installation](../getting-started/installation.md) for the full runnable
app this excerpt comes from:

```typescript
const postsResource = app.defineResource({
  name: "posts",
  table: posts,
  // Access is fail-closed: no roles/permissions/authorize policy
  // means every operation is denied. public: true is the explicit
  // demo-only opt-out — anyone can read and write.
  public: true,
  methods: ["list", "detail", "create", "update", "delete", "aggregate"],
  aggregate: { enabled: true },
  validator: z.object({
    title: z.string().min(3),
    content: z.string().optional(),
  }),
});

const api = app.defineApi(
  { posts: postsResource },
  { docs: { public: true, path: "/docs", specPath: "/openapi.json" } }
);

export default api;
```

In a real app, replace `public: true` with `roles`, `permissions`
(evaluated through `auth.can`), or an `authorize` callback, and guard
docs with `docs.authorize` instead of `docs.public`. See
[Multi-Tenancy & Access Control](../guides/multi-tenancy-and-rbac.md).

## Configuration Options

| Option | Type | Description |
| :--- | :--- | :--- |
| `name` | `string` | The unique name for the resource (used in URLs). |
| `table` | `AnyTable` | The Drizzle table object. |
| `validator` | `StandardSchema \| { create: StandardSchema, update: StandardSchema }` | Schema(s) for validating incoming data. Any [Standard Schema](https://standardschema.dev) validator works — Zod, Valibot, ArkType. |
| `methods` | `ResourceMethodName[]` | Which operations to enable. Default: `list/detail/create/update/delete`. Opt-in: `transition`, `batch-create`, `batch-update`, `batch-delete`, `batch-transition`, `aggregate`, `import`, `restore` (transition routes also require a `workflow` config, `import` a `defineImport` descriptor plus the import plugin, `restore` a `softDelete` config). Nothing mounts from config presence alone; unknown names throw. |
| `middleware` | `MiddlewareHandler[]` | Hono middleware specific to this resource. |
| `public` | `boolean` | Explicitly allow unauthenticated access. Default `false` — access is fail-closed: no `roles`/`permissions`/`authorize` policy and no `public: true` denies every operation. Demo only. |
| `roles` | `string[] \| Partial<Record<ResourceMethodName, string[]>>` | Allowed roles for all methods, or per method. Matched against `auth.getRole` / context role. |
| `permissions` | `Partial<Record<ResourceMethodName, string>>` | Permission string per method, evaluated via `auth.can(appContext, permission, record?)`. |
| `authorize` | `(appContext, action, record?) => boolean \| Promise<boolean>` | Custom per-operation (and per-record) authorization callback. |
| `softDelete` | `string` | The column name used for soft deletion. |
| `timestamps` | `boolean \| { createdAt: string, updatedAt: string }` | Enable automatic timestamp management. |
| `pagination` | `ResourcePaginationConfig` | Cursor / offset pagination settings (`type`, `defaultLimit`, `maxLimit`). |
| `aggregate` | `ResourceAggregateConfig` | Analytics settings for `GET /aggregate`. Mounting requires `"aggregate"` in `methods`; this config alone mounts nothing, and `{ enabled: false }` disables it. |
| `idempotency` | `IdempotencyConfig` | Safe mutation retries with `Idempotency-Key` and payload fingerprinting. |
| `rateLimit` | `ResourceRateLimitConfig` | Sliding window rate limiting with standard RFC headers. |
| `workflow` | `ResourceWorkflowConfig` | State machine transitions, role gating, and locked document enforcement. |
| `audit` | `ResourceAuditConfig` | Field-level before/after diff tracking and audit sink logging. |
| `webhooks` | `ResourceWebhooksConfig` | Transactional outbox event dispatching with HMAC-SHA256 signatures. |
| `tenancy` | `boolean \| ResourceTenancyConfig` | Per-resource tenancy override: `{ field }` renames the tenant column, `{ skip: true }` declares a shared/global table, `{ inheritFromParent / masterData }` shares parent-tenant master data. The tenant itself is resolved by the global `tenancy` config in `createApp` — there is no per-resource resolver. |
| `fields` | `Record<string, FieldRule>` | Field-Level Access Control: per-field `read` / `write` rules (`boolean`, role list, permission string via `auth.can`, or predicate) plus optional `mask`. Unknown rule shapes deny and fail startup validation. |
| `hidden` | `(keyof TSelect)[]` | Server-only fields: stripped from every response/system payload, never accepted from the client, cannot be opted back in. A before-hook may set them (server-generated `keyHash`/token). Startup warns when a secret-looking field is in neither `hidden` nor `writeOnly`. |
| `writeOnly` | `(keyof TSelect)[]` | Client may send (validator + field write rules apply, before-hook may hash), never read back: absent from responses, search/filter, audit/outbox, and the read schema (present in the write schema). For passwords/webhook secrets. |
| `unique` | `UniqueRule[]` | Declarative uniqueness on every write: `["sku", ["tenantId","code"], { fields: ["email"], ignoreCase: true }]`. Tenant-scoped, live rows only, intra-batch duplicates caught, 409 `UNIQUE_CONFLICT`. Keep a DB unique index as the race backstop (its violation also maps to 409). Replaces restore-only `uniqueFields`. |
| `references` | `Record<string, ReferenceRule>` | Declarative FK existence: `{ customerId: customers }` or `{ customerId: { table: customers, softDelete: "deletedAt" } }`. Ghost/trashed/cross-tenant targets answer 422 `REFERENCE_NOT_FOUND`. |
| `includeRestrictedFields` | `boolean \| string[]` | Opt FLAC-restricted fields back into system payloads (outbox/audit/webhook). Default: restricted fields are stripped/masked there too. |
| `computed` | `Record<string, Function>` | Virtual fields computed at query time. |
| `namingSeries` | `ResourceNamingSeriesConfig` | Auto-generated sequential business identifiers (e.g. `INV-2026-#####`), allocated from the atomic `naming_counters` table — create (and, when upgrading, seed) it first or allocation fails loudly. |

## Automatic CRUD Endpoints

When you define a resource, Honocube automatically generates the following Hono routes:

- `GET /` - List all records (with pagination, search, and filter).
- `GET /:id` - Get a single record.
- `POST /` - Create a new record.
- `PATCH /:id` - Update an existing record.
- `DELETE /:id` - Delete a record (or soft-delete if configured).
- `PUT /:id` - Documented alias of `PATCH /:id` (partial update), registered in the method registry until its removal.

All other operations are explicit opt-ins via `methods` — batch, aggregate, import, and sync-downstream routes never mount by default or from config presence alone (a tenancy hierarchy, `masterData`/`inheritFromParent`, or `allowDownstreamSync: true` does not mount `POST /sync-downstream`; name `"sync-downstream"` in `methods`, with `allowDownstreamSync: false` as a veto).

## One write pipeline for every mutation

Create, update, delete, batch-update, batch-delete, import rows and
sync-downstream all run the same sequence: per-record
authorization, field-level write policy, workflow state/locks,
**validation, then hooks** (a before-hook receives validated,
normalized data — guard hooks never re-check raw scalars), then
**re-sanitization** of whatever the hook produced (field policy,
tenant, workflow status; `hidden`/`writeOnly` secrets a hook sets
are preserved), declarative `unique`/`references` checks, the write
itself, and
audit/outbox/search/event/cache effects. No surface can skip a step
another surface enforces.

Consequences worth knowing:

- **Batch writes are atomic.** Any missing, out-of-scope, unauthorized or
  workflow-locked id fails the whole batch and nothing is written. There
  are no silent skips; counts, audit and outbox entries cover only rows
  actually written (one entry per record, `metadata.source: "batch"`).
- **Workflow status is never set directly.** `PATCH`, batch-update and
  import payloads that try to change status are rejected (import: as a
  row error); creates always start in the workflow's initial state.
  Transitions run through `POST /:id/transition { action, reason?,
  expectedState? }` or `POST /batch-transition { ids, action }`
  (opt-in, workflow required) with compare-and-swap on the current
  state. Detail responses carry server-computed `allowedActions`.
- **Import config lives outside the resource**: declare
  `defineImport({ name, sheets })` from `@honocube/import` and pass it
  to `createImportPlugin({ imports: [...] })`. Flat route:
  `POST /import { rows, dryRun?, mode? }` (opt-in, JSON only —
  CSV/Excel parsing is the client's job). Workbook routes:
  `GET /imports/:name/template`, `POST /imports/:name/preview`,
  `POST /imports/:name/run` with `{ sheets: { [sheet]: rows[] } }` —
  nested parent/child sheets, dynamic pivot columns, separated
  values, and foreign lookups in one import. Each row succeeds or
  fails independently through the same write pipeline as batch; the
  report is `{ created, updated, unchanged, skipped, errors }` plus
  row payloads. `dryRun`/preview is full validation with no writes.
  `mode` is `upsert` by default; `create-only` / `update-only` only
  when the sheet allows them. Duplicate lookup keys are row errors.
- **Restore**: with `softDelete` configured and `"restore"` opted in,
  `POST /:id/restore` resurrects a trashed record under its own
  `restore` permission (no child cascade). A unique value reused while
  trashed answers `409 UNIQUE_CONFLICT`. `GET /?trashed=true` (trash
  bin) and `GET /:id?trashed=true` reveal trashed records only to
  callers passing the `restore` check; everyone else sees the live
  view as usual.
- Audit/outbox actions reuse `create`/`update`/`delete` (and
  `transition` / `restore`); the originating surface is in `metadata.source` /
  payload `source` (`single`, `batch`, `import`, `sync`).
- **Batch family**: `POST /batch-create { items }`,
  `PATCH /batch-update` as `{ ids, data }` or per-row
  `{ items: [{ id, data }] }`, `POST /batch-delete { ids }`,
  `POST /batch-transition { ids, action }` — all opt-in, atomic, and
  bounded by `maxBatchSize` (default 100, `400 BATCH_TOO_LARGE` beyond
  it). `Idempotency-Key` works on batch routes like every write route.

## Custom Validators

You can provide different validators for creation and updates:

```typescript
validator: {
  create: z.object({
    email: z.string().email(),
    password: z.string().min(8),
  }),
  update: z.object({
    name: z.string().optional(),
  }),
}
```

## Hooks

Hooks allow you to inject logic at various stages of the request lifecycle:

- `beforeFetch` / `afterFetch`
- `beforeCreate` / `afterCreate` (also per record in batch-create)
- `beforeUpdate` / `afterUpdate` (also per record in batch-update)
- `beforeDelete` / `afterDelete` (also per record in batch-delete)
- `beforeBatchCreate` / `afterBatchCreate`, `beforeBatchUpdate` /
  `afterBatchUpdate`, `beforeBatchDelete` / `afterBatchDelete` —
  once per batch, seeing every sibling row; substituted
  records/ids are prepared from scratch
- `beforeImport` / `afterImport`

Order per record is fixed: authorization → field policy → workflow →
**validator → before-hook** → re-sanitization → `unique`/`references`
checks → write. A before-hook receives validated, normalized data
(trim/lowercase in the validator, not the hook); its return is
re-sanitized but not re-validated, and it may set `hidden`
(server-generated secret) or transform `writeOnly` (hashing).

```typescript
hooks: {
  beforeCreate: async (data, c, tx, appContext) => {
    // data is already validated. Enrich it; the return value is
    // re-sanitized (field policy, tenant, workflow status)
    // before the write — hooks cannot bypass policy.
    return { ...data, slug: slugify(data.title) };
  },
}
```

Next, learn how to handle [Relationships](./relationships.md).
