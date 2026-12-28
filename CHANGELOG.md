# Changelog

All notable changes to the HonoCube framework will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

Breaking changes accumulated since 2.0.2 (P0 trust fixes plus the
approved API-surface work). No version number yet: the next release
will be a major bump, numbered by the maintainer at the release gate.
Nothing here is published. Internal dependency ranges and package
versions are intentionally untouched until that gate, so the workspace
keeps installing as one train. The docs site (announcement bar +
notices on the installation/package/plugin/deploy pages), the root
and package READMEs, the examples, and `llm.txt` now say so where a
first-day reader lands: npm `latest` is `@honocube/api` 2.0.2, the
rest of this train is not yet on npm, and trying `main` means
cloning the monorepo and using the workspace packages.

### True gaps v3 — batch hooks, secrets, unique/references, docs, seed deadlock

- **`beforeBatchCreate`/`afterBatchCreate` now run** (declared but
  never invoked); substituted records are prepared from scratch.
  Batch-update/delete also run per-record `beforeUpdate`/
  `afterUpdate`/`beforeDelete`/`afterDelete`.
- **Validator runs before before-hooks** (breaking): hooks receive
  validated, normalized data; their return is re-sanitized, not
  re-validated. Invalid input can no longer answer a hook's 409.
- **`hidden` is server-generatable**: client payloads still cannot
  set it, but a before-hook may (NOT NULL `keyHash`/token columns).
  New **`writeOnly`**: client sends a secret (required password
  validates, hook hashes), it is never read back anywhere.
- **Declarative `unique` / `references`** on resources, enforced on
  create/update/batch/import/restore (composite, `ignoreCase`,
  tenant-scoped, soft-delete aware, intra-batch). `uniqueFields`
  is removed (rename to `unique`). Database unique/FK violations
  map to 409 `UNIQUE_CONFLICT` / 422 `REFERENCE_NOT_FOUND`.
- **Docs UI has no CDN by default**: built-in self-contained viewer;
  `docs.scriptUrl` opts into a self-hosted Scalar script.
  `renderScalarDocsHtml` is renamed `renderDocsHtml`.
- **Metadata seed deadlock fixed**: non-metadata writes no longer
  await seeding inside their transaction (validateWrite/writeSink),
  the kernel prepares outside the transaction whenever a
  validateWrite plugin is installed, seeding is sequential and
  retry-idempotent across instances, and plugins may expose
  `ready` to await boot work.

### Frontend — shipped CSS, relation labels, exact display, workflow kanban

- **One CSS import styles generated screens.** `@honocube/ui/styles.css`
  (re-exported by `@honocube/app/styles.css`) now ships zinc tokens,
  a minimal base, and the utility classes the ui/app components use
  compiled to plain CSS (`packages/ui/scripts/generate-styles.mjs`,
  fail-loud on unmapped classes). Previously only tokens shipped, so
  screens were unstyled unless the host ran Tailwind over the
  packages' dist output. Tailwind hosts keep working via the
  retained `@source`/`@theme` mapping; no Tailwind dependency added.
- **Relation labels instead of raw ids** in table/kanban/list/grid
  (`useRelationLabels`/`resolveRelationLabels` in core: field
  endpoint → app target collection → sibling endpoint, one list
  request per relation plus detail fallback, brief cache, raw-id
  fallback on failure). The form combobox now resolves the target
  collection's declared endpoint instead of guessing `/api/<target>`.
- **Exact display formatting**: `minorUnits` on currency/number
  fields (cents render as dollars, string-shifted, never float),
  `format: "percent"` with points/fraction scale, decimal percent,
  and select-option `color` dots/tints across views.
- **Kanban drag goes through the workflow transition endpoint**
  when grouping by the workflow field (reason prompt when required,
  revert + message when no transition exists or the transition
  method is not mirrored); plain PATCH only without a workflow.
  Also fixes the non-workflow drag payload shape (`{id, data}`).
- **Saved named views** (config `table.savedViews` + user views
  persisted via a storage adapter, localStorage by default),
  **config-driven filter operators** (`filter.operators`, type-based
  defaults, backend vocabulary only), and **calendar end-date
  spanning** with select-color event tints.

### Small fixes — metadata table name, currency SQLite rates, benchmark dialects

- `declareMetadataTable` with a missing/empty name again throws the
  guidance error (`table name is required — name it after your
  resource, e.g. "purchase_order_metadatas"`) in all three dialects;
  the optional-prefix resolution no longer masks it behind a generic
  identifier error. Plural per-resource name, no default, unchanged.
- Currency exchange rates on SQLite/D1 are exact decimal `text`, not
  `real` (binary float), matching PostgreSQL `numeric(20, 10)` /
  MySQL `decimal(20, 10)` and the `DecimalString` port boundary.
  String-mode columns take the exact normalized decimal text; a
  bring-your-own float column still takes a number. Clean break:
  recreate `exchange_rates` from the current gist.
- `packages/api/scripts/benchmark.mjs` accepts `--db
  sqlite|postgres|mysql` (PostgreSQL via PGlite or `HONOCUBE_PG_URL`,
  MySQL via `HONOCUBE_MYSQL_URL`; optional drivers, not dependencies).

### Frontend contract alignment (`@honocube/core`, `@honocube/app`)

- **Workflow executes through the transition endpoint.** The frontend
  no longer PATCHes the status field (rejected
  `WORKFLOW_STATUS_FORBIDDEN`); `useCollectionWorkflow` posts
  `{ action, reason?, expectedState?, expectedVersion? }` to
  `POST /:id/transition`, honors the backend `actions` shape and the
  detail response's `allowedActions`, and prompts for `requireReason`.
  `WorkflowActionBar` hooks-order bug fixed.
- **Realtime tenant param removed.** The SSE client no longer appends
  `?tenantId=` (the server resolves the tenant and rejects the param);
  SSR no longer reports a fake "connected" status.
- **Opt-in methods awareness.** Collections mirror backend `methods`;
  transition/batch/import UI is only offered when the method is
  mounted. A `permissions` config default-hides ungranted methods.
  One endpoint helper everywhere (explicit route endpoint wins).
- **Kernel fields are not client-writable.** Tenant, timestamps,
  soft-delete stamp, hidden fields, naming series, workflow status,
  and computed/read-only fields are stripped from write payloads
  (including child rows and import rows) and read-only in forms.
  Metadata values nest under `metadata` only with `metadata: true`.
- **Frontend config stays separate from the backend definition**;
  importing it (`defineCollection({ resource })`) is optional and
  every derived value can be overridden.
- **Gantt vocabulary removed** (`ViewType`, view switcher, config)
  until a charts plugin provides it; unknown views no longer silently
  render as table. Metadata testids renamed from `custom-field-*`;
  async combobox no longer falls back to raw `fetch` bypassing
  auth/tenant headers. Jobs intentionally have no screen.
- FE↔BE contract tests boot a real in-memory backend and drive the
  frontend contract surface against it.

### Background jobs (`@honocube/jobs`)

- **New package `@honocube/jobs`** plus job contracts in
  `@honocube/contracts` (`defineJob`, `enqueue` options, versioned
  envelope, handler registry, pluggable `QueueAdapter`). Jobs are
  registered in code, once, the same for all tenants; no admin UI, no
  kernel-owned tables, no vendor SDK in the kernel.
- **Reference adapters**: Cloudflare Queues (producer adapter +
  `queue` consumer handler, structural typing, `send`/`sendBatch`,
  `delaySeconds`) and an in-memory adapter for dev/tests (injectable
  clock/scheduler, delay + retry, enqueue idempotency dedupe,
  dead-letter capture). Redis/Kafka/etc. are a developer-implemented
  `QueueAdapter` — see the background-jobs guide.
- **Tenant context propagates in the envelope and fails closed**
  (required by default; explicit `tenant: "none"` system jobs and
  single-tenant opt-in). Delivery is at-least-once on every transport;
  retry/backoff, non-retryable errors, dead-letter reasons and
  idempotency-key dedupe semantics are documented in the guide.
- **First users, opt-in**: `@honocube/webhooks` and `@honocube/email`
  accept an explicit `jobs` client (contracts `Jobs` interface only —
  no dependency on `@honocube/jobs`). With it, webhook delivery
  (`webhooks.deliver`, one job per outbox record, tenant +
  `webhooks.deliver:<outboxId>` idempotency key, retry mapped exactly
  from `maxAttempts`/`retryBackoffMs`) and email sending
  (`email.send`, rendered snapshot, caller idempotency key) enqueue
  jobs whose handlers the developer registers in their runner;
  retryable vs non-retryable failures map per package (webhooks:
  408/429/5xx + transport retry, other 4xx/blocked URL dead-letter;
  email: transient sender errors retry, permanent 4xx dead-letter).
  Without `jobs`, behaviour is unchanged: webhooks inline + outbox
  poll, email inline / 501 without a sender.
- **Webhook claim atomicity.** The jobs-mode pre-enqueue claim is
  now conditional (`OutboxStore.claimPending`: `pending` →
  `processing` only, attempts untouched) instead of an
  unconditional `updateStatus` from a stale snapshot, and the
  enqueue is skipped when the claim loses — a record the outbox
  poll already delivered/failed/claimed between commit and claim
  is never resurrected or attempt-rewound. Jobs mode requires
  `claimPending` at construction (shipped memory/Drizzle stores
  implement it; custom stores add one conditional update).
  `recoverStuckWebhookDeliveries` likewise resets attempts only
  conditionally (`OutboxStore.resetClaim`, exact stuck state), so
  recovery never re-opens the claim gate on a record a queue retry
  has since claimed. MySQL remains SQL-generation/simulated for
  these conditional updates — no live MySQL proof.

### Metadata (`@honocube/metadata`) — custom-fields folded in

- **One thing named metadata (clean break, pre-stable).**
  `@honocube/custom-fields` is removed; `@honocube/metadata` replaces
  it with no compatibility shim. Contracts rename accordingly
  (`MetadataFieldDefinition` with `resource` instead of `collection`,
  `validateMetadataValues`/`validateMetadataDefinition`, typed
  `MetadataValidationError`); core/app/cli/docs follow. See the
  metadata guide's migration note for the full mapping.
- **Opt-in per resource.** `metadata: true` on a resource config
  (default off) plus explicit stores on `createMetadataPlugin`:
  one definitions store and one value store per enabled resource.
  Enabling without the plugin or without that resource's value store
  fails app assembly — no implicit in-memory default (memory stores
  are explicit, tagged, and guarded like sibling plugins).
- **Developer-owned tables via gist, per dialect.** Shared
  `metadata_definitions` plus each resource's own
  `<resource>_metadatas` values table (developer names it, e.g.
  `purchase_order_metadatas`): one row per (record, tenant) holding a
  JSON values object, validated against typed definitions at write
  time. Values are not core reporting data. Schema factories,
  shipped SQL, and docs gists are generated from one source;
  column-mapping adapters cover existing tables. SQLite live-tested,
  PostgreSQL/D1 where scratch drivers exist, MySQL
  SQL-generation (simulated, labelled).
- **Surface.** `/metadata/definitions*` CRUD, `/metadata/validate`,
  `/metadata/:resource/:recordId` value get/set/patch/delete, and a
  standalone `createMetadataService` for code registration.
  Tenant-scoped values, fail-closed throughout; UI unbound; auth
  untouched.
- **Definitions are shared, values tenant-scoped (P1).**
  `metadata_definitions` drops its `tenant_id` column (unique
  `(resource, name)`; one definition shape for all tenants, seeded
  in code or managed via operator-gated routes), while
  `<resource>_metadatas` values stay tenant-scoped and fail closed.
  Definition service/store calls lose their tenant-scope argument;
  a legacy `tenantId` in a definition body is ignored. Migration
  (dedupe per-tenant definitions, replace indexes, drop the
  column) is documented in the metadata guide.
- **Definition authorization split.** Shared definitions are
  operator-level data, so definition writes
  (`POST/PUT/DELETE /metadata/definitions*`) move behind a
  separate `authorizeDefinitions` hook that **defaults to deny**:
  the tenant-facing `authorize` hook and `public: true` no longer
  grant them, and a tenant admin cannot redefine fields for other
  tenants. The operator hook needs no resolved tenant and need not
  pass `authorize`; declared permissions split into
  `metadata:manage` + `metadata:definitions:manage`. Deployments
  managing definitions over HTTP must add the hook (or seed in
  code / use the service). Value routes still do not verify record
  existence or per-record resource permissions — no kernel
  record-access seam exists for plugins yet; gate in `authorize`.
- **Payload metadata persists on write (P1).** A `metadata` object in
  a `metadata: true` resource's create/update payload (batch and
  import included) is validated and persisted through the explicit
  per-resource value store in the same transaction/driver batch as
  the record via the new kernel `writeSink` plugin seam — create
  replaces, update merges (`null` removes), no second call. The
  Drizzle store is tx/enlist-capable (generated-id creates on D1
  need a client id, like nested creates); memory/custom stores
  defer to after-commit. `metadata: true` is authoritative in both
  directions at assembly.

- **Tenant-scoped definitions (shared + own overlay).** Supersedes
  the shared-only bullet above: with tenancy enabled a definition
  is shared (operator) or one tenant's own, shadowing the shared
  `(resource, name)` for that tenant only; values validate against
  the writing tenant's effective set. Single mode is unchanged
  (plain definitions, no tenant concepts). Clean break, fresh gist.
- **Dynamic custom objects (opt-in).** `createCustomObjectService`
  in `@honocube/metadata` (same plugin mounts both): runtime-defined
  objects reusing the six metadata field types/validators plus
  validated records in developer-owned `custom_objects` /
  `custom_records` tables (gist x3 dialects). Explicit stores only
  — absent them, `/metadata/objects*` 404s. Tenancy mirrors
  definitions (single: plain objects, one gate; multi: shared
  operator + tenant-own overlay, records tenant-owned, default
  deny). Query is equality filter + text search + sort +
  pagination, fail-loud; object delete blocked while records
  exist; no relation type, joins, or group-by.

### Examples and deploy guides

- **Deployable API starters** in `examples/`: `api-workers`
  (Cloudflare Workers + D1 — adapter factory, `runtime: "workers"`,
  write-guard atomicity, shipped idempotency store) and `api-node`
  (Node/VPS — systemd + Caddy, migrate script, `trustProxy`/runtime
  env). Both gate resources and docs behind an API key (no
  `public: true`), ship migrations and tests, and join the
  workspaces (`dev:workers` / `dev:node`). `wrangler` and
  `@hono/node-server` stay out of the monorepo lockfile; each
  README names the install for your own project.
- **Deploy guides** for Workers/D1 and VPS/Node (migrations,
  secrets, fail-fast stores, nested-create/write-guard caveats,
  backup; systemd/Caddy, `node-single` vs `node-multi`,
  SQLite vs PostgreSQL/MySQL, logs).
- **Docs snippet harness** (`packages/api/tests/docs/`): every
  `@honocube/*` import in docs/llm.txt/homepage/READMEs/examples
  must exist in package source, bare package mentions must be real
  packages, JSON fences parse, bash fences pass `bash -n`, and the
  api README SQL fences execute against libSQL. Rot fixed:
  api-gateway/openapi-docs `app.defineApi` pattern with docs
  `authorize`, idempotency guide (shipped store, `ttlMs`, claim
  port), llm.txt interfaces/opt-in batch, homepage snippet and
  `@honocube/admin` → `@honocube/app`.

### Coverage floor and risk-target tests

- **FTS5 sanitize:** hyphenated search terms (`well-known`, `-x`) no
  longer produce invalid FTS5 syntax (a hyphen in a bareword is
  column-filter syntax); terms split into their parts.
- Removed dead `events/visibility` duplicates
  (`matchesTenantFilter`/`matchesRealtimeFilter`/`toIdsOnlyEvent`,
  unexported and uncalled); tenant/type visibility lives only in the
  event bus, ids-only construction only in the publisher.
- `@honocube/api` now carries a vitest v8 coverage floor (all of
  `src/**`, thresholds in `packages/api/vitest.config.ts`); run it
  with `yarn workspace @honocube/api test:coverage`.

### Breaking — security (P0.1)

- **Domains:** registering an existing (normalized) domain answers
  `409`; domain type is derived server-side (clients can no longer
  force subdomain activation); custom domains stay `pending` until DNS
  ownership is proven; verification tokens are serialized only to the
  owning tenant at creation; domain uniqueness is enforced by a unique
  index (dedupe legacy duplicate rows before adding it).
- **`trustProxy` defaults to `false`.** `x-forwarded-host` (host-based
  tenant selection) and forwarded IP headers are ignored unless you
  set `trustProxy: true` behind a proxy that overwrites them. The host
  selects a tenant; authenticated membership still authorizes it
  (mismatch → 403). Proxy deployments must opt in explicitly.
- **SSRF guard:** webhook dispatch, the webhook test endpoint, and
  automation `webhook_post` share one outbound-URL guard — https-only,
  private/reserved/loopback/link-local/metadata addresses denied,
  reserved headers (signature/Host/Content-Length) not overridable,
  signature applied last, timeouts and response-body caps; delivery
  records no longer store the full `responseBody`. Internal endpoints
  need explicit opt-ins (`allowHttp`, `allowedHosts`,
  `allowPrivateHosts`); `allowedHosts` is the strong mode where DNS
  pinning is unavailable (e.g. Workers).
- **Plugin tenant isolation:** webhooks, audit, automation,
  notifications, email, media, custom-fields, and domains scope every
  object by tenant — cross-tenant by-id access answers 404, an
  unresolved tenant answers 403 (never an all-tenants fallback), ids
  are server-generated (cross-tenant reuse → 409), and there are no
  global endpoints/rules. Legacy unstamped rows are visible only in
  explicit single-tenant mode (`tenancy: { mode: "single" }` per
  plugin). Audit manual entries can no longer forge actor/tenant.
  Media rejects `javascript:` / `data:text/html` URLs.
- **Currency is platform-global:** `createCurrencyPlugin` now requires
  `scope: "global"` and throws at startup without it; gate `write`
  actions with a platform-admin `authorize`.
- **Plugin `authorize`** hooks receive a third argument carrying the
  action (`read|write|clear|send`).

### Breaking — projection discipline (P0.3)

- Field permissions hold on every surface: hidden fields are always
  stripped; FLAC-restricted fields are stripped/masked in outbox,
  webhook, and audit payloads unless the resource opts in via
  `includeRestrictedFields`.
- Optimistic-concurrency errors no longer embed `currentRecord`
  (versions only). Authorization runs before OCC checks; row-level
  denial answers 404.
- **Realtime/SSE events are ids-only** (`{ type, resource, ids, … }`);
  subscribers refetch through list/detail policy. Streams mount only
  when list/detail is enabled, with subscriber/buffer caps and
  periodic re-authorization.
- Related rows are tenant-checked from the raw row; a tenanted
  relation with no tenant value is not visible unless declared global.
- Unknown `fields` rule shapes deny and **throw at startup**.
- Computed fields see the caller-visible row (after hidden/FLAC
  removal). Denied fields are not search-indexed/matched for that
  caller.
- **Sync-downstream** copies through the system projector: hidden
  fields never cross tenants and FLAC-restricted fields are dropped
  (never copied as their mask). `matchField` must name a visible
  business column (hidden/FLAC/tenant/system fields → 400), and one
  request is bounded (≤100 target tenants, ≤1000 records, ≤1000
  record×tenant units). The route is **opt-in only**: it mounts only
  when `"sync-downstream"` is named in `methods` — hierarchy,
  `masterData`/`inheritFromParent`, or `allowDownstreamSync: true`
  alone mount nothing, `allowDownstreamSync: false` vetoes it, and
  selecting it without a subsidiary resolver or with tenancy disabled
  fails startup. Authorization is the dedicated `sync-downstream`
  action plus `create`/`update`, and every target is authorized
  before any write (create candidate stamped with the target tenant,
  merged overwrite candidate, existing row on skip; overwrite binds
  `expectedVersion` under version control) — any denial fails the
  whole request with nothing written.
- **Response cache:** list/aggregate keys include a caller policy
  fingerprint (roles, FLAC denials, permission outcomes), so a role
  change misses entries cached under the old policy; caching is
  refused when tenancy is configured but no tenant resolved. Detail
  and slug responses are no longer written to the response cache
  (the old detail cache was write-only).
- **Import** results (`creates`/`updates`/`unchangedRows`) are
  projected for the caller and the import event payload for the
  system audience. Matched-but-not-writable rows (other tenant, out
  of scope, trashed) collapse into the mode's ordinary match error;
  FK errors no longer echo the probed value. **FK resolution is
  tenant-scoped:** under active tenancy a non-global target resolves
  only inside the caller's strict write tenant (by name or id;
  duplicates within scope are ambiguous and fail collapsed, and a
  target without the tenant column fails closed). Declare
  `tenancy: false` on `import.foreignKeys` (new) or the matching
  `relations.one` entry for genuinely global targets; bypassed or
  absent tenancy is unchanged.
- Batch-delete/batch-transition row-authorize failures answer 404
  like missing ids (no 403 existence oracle), matching batch-update.
- `@honocube/core` conflict extraction is versions-only: a legacy
  `currentRecord` in an error payload is ignored; refetch through
  detail for the server row.

### Breaking — atomicity truth (P0.2)

- Writes are atomic or refused **before** anything is prepared — no
  "409 after row 1 committed", no false-success deletes (affected-row
  checks; empty updates emit no effects; batch counts are exact).
- Batch-only drivers (D1, neon-http) need the write-guard table for
  compare-and-swap writes: declare `atomicity: { writeGuard: true }`
  and create `honocube_write_guard`, or those writes refuse with
  `ATOMIC_BATCH_GUARD_REQUIRED`. DDL for all dialects is in the
  `@honocube/api` README (schema factories exported).
- **Naming series** allocate from the atomic
  `honocube_naming_counter` table keyed by (tenant, series):
  concurrent creates never duplicate (gaps after failure are possible,
  reuse is not). A missing table fails loudly; the old LIKE-scan is an
  explicit `legacyScan: true` opt-in with a warning. **Before
  upgrading an existing series, seed the counter from the numeric
  maximum already issued, including soft-deleted rows.** Date tokens
  use the tenant timezone, falling back to UTC.
- **Idempotency** storage is an atomic claim port
  (`claim`/`complete`/`release`): legacy get/set-only storages throw
  at startup unless `idempotency.allowLegacyStorage: true`; replay
  re-authorizes first; only 2xx responses are cached (4xx re-execute);
  fingerprints include `If-Match`. No shared/D1 store ships yet —
  reference SQL is in the `@honocube/api` README.
- Custom adapters compile-break: `WriteResult` +
  `capabilities()` are part of the adapter contract, and
  update/delete statements compose predicates inside the adapter.
  MySQL write packets are normalized (never treated as records).

### Breaking — fail-fast defaults (P0.6)

- Declare `runtime: "node-single" | "node-multi" | "workers"` in
  `createApp` (never sniffed). Undeclared = warn once per concern;
  `node-single` = in-memory defaults correct and silent;
  `workers`/`node-multi` = an *implicit* in-memory default (rate
  limit, idempotency, event bus, plugin stores) **throws at startup**
  naming the concern and the opt-out. Explicitly passed memory stores
  stay allowed with a warning; `state: { memoryStores: "allow" }` is
  the explicit opt-out. `strategy: "none"` warns everywhere and throws
  under workers/node-multi unless explicitly allowed.
- **D1 nested creates** without a client-generated `id` are refused
  before any write with `D1_NESTED_TRANSACTION_UNSUPPORTED` (supply
  client UUIDs for the batch path, split the calls, or use a driver
  with interactive transactions such as libSQL).

### Breaking — search (P0.4)

- FTS relevance ranking is a two-phase ranked-id query (the old
  per-row MATCH re-run could take ~20s at 10k rows). Tie-breaking is
  `id ASC`; relation-only matches append after local ranked matches.
- `%` and `_` in search/filter input match literally (LIKE escaping).
- Relevance-ranked search combined with cursor pagination is refused
  (`INVALID_SEARCH_CONFIG`) instead of silently paging wrong; use
  page/limit or a field sort for cursor pages.
- **Rebuild full-text indexes on upgrade/config change:** existing
  FTS5/tsvector/full-text indexes may still contain values from
  fields that are now hidden or FLAC-denied — query-time filtering
  does not purge them. Drop/recreate (or recompute + reindex) after
  upgrading and after changing `search.fields`, `hidden`, or field
  read rules, and audit external-content tables and sync triggers,
  which keep copying whatever columns they declare. No automatic
  rebuild helper ships; index DDL stays deployment-owned (see the
  search docs).

### Breaking — API surface since 2.0.2

- **Fail-closed access:** a resource with no `roles` / `permissions` /
  `authorize` policy denies every operation unless `public: true`;
  docs answer 403 without `docs.authorize` or `docs.public: true`.
- **Explicit methods:** `list/detail/create/update/delete` mount by
  default; `aggregate`, batch family, `transition`, `import`,
  `restore`, and `sync-downstream` mount only when named in
  `methods` — config presence alone mounts nothing, and unknown
  method names throw.
- Removed: `toggle`, the `/stats` alias (use `/aggregate`), the import
  template route and import jobs. Added: workflow
  `POST /:id/transition`, batch-create/update/delete/transition,
  single `POST /import` (JSON, `dryRun`, partial-success report), and
  soft-delete `POST /:id/restore`.
- **Feature → Plugin** rename across the plugin contract
  (`createApp({ plugins })`); one shared write pipeline for single,
  batch, import, and sync-downstream mutations.

### Docs & CLI (P0.5a)

- Quickstart/installation snippets actually run (install line names
  `zod` + the `@libsql/client` driver, table creation included,
  `public: true` flagged demo-only, `aggregate` in `methods`, docs
  public, `export default api`) and are extracted + executed by
  `packages/api/tests/docs/quickstart.test.ts`.
- Multi-tenancy & RBAC guide rewritten against the real types (global
  `tenancy`, per-resource overrides, `fields` FieldRule, `auth.can`,
  plugin single-tenant mode, currency `scope: "global"`); the old
  guide's `tenant`/`flac` options never existed.
- CLI: `honocube generate <plugin>` and the legacy
  `honocube <plugin>` both work; shebang added; `currency` and
  `domains` are generatable; `--help` exits 0; error text is honest
  (`import` is the only plugin package with no tables).
- Every publishable package ships a README and LICENSE; `files`
  arrays list only files that exist.

### Performance (paved road A + B)

- List `meta.total` can be opted out per resource
  (`pagination: { total: "never" }`) or per request (`?total=false`);
  request-scoped memoisation for app context/roles/adapter factory;
  field-permission evaluation hoisted out of the per-row loop; SSE
  frames serialised once per event.
- Plugin stores push predicates into SQL: automation/notification
  dispatch enumerates only wildcard + matching-resource rules,
  notification inbox read/limit and unread `count(*)` (new optional
  `NotificationStore.count`, list-length fallback for custom stores),
  mark-all-read is a single tenant-scoped `UPDATE`, webhook delivery
  status filters before `LIMIT` (full pages), and custom-fields /
  email / media / currency lookups filter in SQL. JS tenant checks
  remain as backstop.
- Plugin schema factories and checked-in `schema/<dialect>.sql` now
  declare the indexes those predicates need (outbox status/retry,
  deliveries tenant/timestamp, notifications tenant/read/created,
  rules resource/enabled, custom-fields collection/tenant, audit
  tenant/resource/record/timestamp, email/media/domains composites).
  Existing tables are not altered — add the indexes in your migration.
- New docs guide: Performance & Index Guidance (composite indexes per
  query shape, aggregate and MySQL partial-index caveats). An
  `indexGuidance()` generation API is deferred pending a design
  decision on its shape/enforcement.

### Transactional posting seam

- **`workflow.hooks.transactionalAfterTransition`** — new explicit
  hook running inside the real interactive transaction, after the
  transition update + relation sync + cascade + outbox persistence,
  before commit, with `(transition {from,to,action,reason}, written
  record, c, tx, appContext)`. Throwing rolls back status/version,
  relations/cascade, posting rows written via `tx` and the outbox
  entry in the same transaction; no audit/event/`afterTransition`
  post-commit effect fires. Batch-transition shares one transaction
  across all units and hooks. Never called for a dry run; route
  selection forces a real transaction whatever the strategy or
  write-guard config. `afterTransition` semantics unchanged
  (post-commit). **Interactive-only:** batch-only drivers
  (D1/neon-http/sqlite-proxy) and synchronous drivers
  (better-sqlite3/bun-sqlite/sql-js, new
  `capabilities().asyncInteractiveTransaction: false`) refuse
  transition units before prepare with
  `500 TRANSACTIONAL_TRANSITION_UNSUPPORTED` — no pretend
  transactional posting on D1, the write-guard cannot run posting
  logic, and a statement-enlistment variant is a design discussion,
  not built. Non-transition writes keep normal routing.

### Migration notes (brief)

1. Create `honocube_write_guard` (batch drivers) and
   `honocube_naming_counter`; seed naming counters including trashed
   rows **before** upgrading.
2. Set `trustProxy: true` only behind a header-overwriting proxy;
   dedupe domain rows before the unique index.
3. Add `roles`/`permissions`/`authorize` (or reviewed `public: true`)
   to every resource and `docs.authorize`; name opt-in `methods`
   explicitly; rename Feature → Plugin.
4. Declare `runtime`; pass shared stores on workers/node-multi or opt
   out explicitly. Give D1 nested creates client-generated ids.
5. Plugins: resolve a tenant per request or opt into
   `tenancy: { mode: "single" }`; currency needs `scope: "global"` +
   platform-admin writes. Replace legacy idempotency storages with
   the claim port.
6. Clients: SSE consumers refetch by id; OCC error handlers stop
   reading `currentRecord`; webhook receivers on http/private hosts
   need the operator opt-ins.
7. Name `"sync-downstream"` in `methods` where downstream sync is
   wanted (and grant the `sync-downstream` action alongside
   `create`/`update`); declare global import FK targets with
   `tenancy: false`; rebuild full-text indexes (see search above).

Honest limits: live MySQL/PostgreSQL/D1 conformance is not claimed by
this section — verification is SQLite/libSQL plus mocked driver
packets. Version numbers, internal dependency ranges, `prepack`
scripts, and publishing are deferred to the release gate.

---

## [2.0.2] - 2026-11-02

### Breaking Changes (from 1.0.8)
- **Peer Dependency Decoupling:** `hono` (`>=4.0.0`), `drizzle-orm` (`>=0.45.0`), and `zod` (`^4.0.0`) are now peer dependencies instead of direct bundled dependencies. This eliminates duplicate library instances in the dependency tree and guarantees that your project's single copy runs.
- **Node.js Engine:** Requires Node.js >= 18.
- **ESM Only:** Package exports ESM modules with strict TypeScript declarations.

### Added
- **Zero-Dependency OpenAPI 3.1 & Interactive Scalar Documentation Engine:**
  - Automated introspection of Drizzle table schemas and Standard Schema (Zod/Valibot/ArkType) validators.
  - Generates full OpenAPI 3.1.0 specification at `/openapi.json` with zero runtime memory allocation (lazy evaluation).
  - Embeds modern, interactive Scalar API Reference viewer at `/docs` via official CDN HTML (zero npm dependencies).
  - Standalone static export function `generateOpenApiSpec()` for CI/CD and SDK code generators.
- **End-to-End Type Safety for Hono Client (`hc`):**
  - Mapped declarative resource configurations to Hono's `Schema` interface (`ResourceSchema`).
  - Native compile-time autocomplete and response inference for `hc<typeof api>("http://localhost")`:
    - Type-checked query filters (`limit`, `sort`, `filter`).
    - Type-checked mutation request bodies (`json: TInsert`).
    - Strongly typed response models (`TSelect[]`, `PaginationMeta`).
    - Full support for versioned route schemas (`v1`, `v2`).
- **Mutation Idempotency Key Engine:**
  - Guarantees exactly-once mutation execution on `POST`, `PATCH`, and `DELETE` via `Idempotency-Key` header.
  - SHA-256 payload fingerprinting to prevent key reuse with modified payloads (`422 IDEMPOTENCY_KEY_MISMATCH`).
  - Concurrent lock resolution with atomic acquisition (`409 IDEMPOTENCY_KEY_LOCKED`).
  - Automatic response caching and cached replay (`Idempotent-Replayed: true`).
  - In-memory `createMemoryIdempotencyStorage()` and pluggable interface for Redis / Upstash / KV.
- **Distributed Edge Rate Limiting:**
  - High-performance sliding window counter algorithm optimized for edge and serverless runtimes (Cloudflare Workers, Fastly, Bun, Node).
  - Standard RFC 6585 / IETF headers (`RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`, `Retry-After`).
  - In-memory `createMemoryRateLimitStore()` and pluggable distributed store adapters.
- **Keyset & Cursor Pagination:**
  - O(1) seek performance for large datasets using indexed composite keys.
  - Bidirectional forward and backward seeking (`cursor`, `after`, `before`, `direction`).
  - Automatic tie-breaker ordering on non-unique sort columns for 100% drift protection.
  - Flat response metadata (`meta: { total, limit, nextCursor, prevCursor, hasNext, hasPrev }`).
- **Analytics & Dynamic Aggregations:**
  - Dedicated `GET /aggregate` endpoint supporting analytical functions: `count`, `sum`, `avg`, `min`, `max`.
  - Multi-dimensional grouping (`groupBy`) and time-series date-histogram bucketing (`dateInterval`: `day`, `week`, `month`, `year`).
- **Enterprise Workflows & State Machines:**
  - Declarative transition graphs, initial states, and illegal transition guards (`400 WORKFLOW_INVALID_TRANSITION`).
  - Role-gated state transitions (`roles`).
  - Immutable locked state protection preventing mutations on finalized documents (`lockedStates`).
  - Transition lifecycle side-effect hooks (`onTransition`).
- **Automated Field-Level Audit Trail:**
  - Tracks before/after field deltas across creates, updates, and deletes with actor identity, timestamps, and IP addresses.
  - Resilient, non-blocking execution sink.
- **Transactional Webhook Outbox:**
  - Reliable at-least-once webhook event delivery.
  - Cryptographic HMAC-SHA256 signature verification (`X-Signature-SHA256`).
  - Configurable exponential backoff retry policies.
- **Multi-Tenancy & FLAC / RBAC:**
  - Automatic tenant scoping injecting `tenantId` into read queries and mutations.
  - Field-Level Access Control (FLAC) for conditional hidden fields and read-only constraints.
  - Row-Level Security (RLS) integration with auth providers.
- **Computed Fields & Naming Series:**
  - Declarative virtual fields resolved on query responses.
  - Collision-free sequential document identifier generation (e.g. `INV-2026-00001`).

### Changed
- Migrated manual test scripts into 40 automated Vitest integration test suites (247 tests passing).
- Removed deprecated `apps/test-api` playground.
- Completely redesigned `apps/docs` with 12 enterprise guides and references.
