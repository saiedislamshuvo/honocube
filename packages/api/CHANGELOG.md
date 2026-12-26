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
keeps installing as one train.

### Internal layout

- `packages/api/src` consolidated from 19 folders to 11 (`config`, `http`,
  `kernel`, `data`, `policy`, `plugin`, `schema`, `events`, `infra`,
  `testing`, `utils`). Public exports and behavior unchanged.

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

### Dialect correctness (PostgreSQL / MySQL / SQLite conformance)

- **Column-aware timestamp stamping:** create/update/soft-delete/
  restore stamps, aggregate timeframe bounds and list/aggregate
  filter/cursor values are shaped by the target column — `Date` for
  date-mode timestamp/datetime columns (PostgreSQL/MySQL, SQLite
  integer timestamp), ISO string for string-mode/text. Previously a
  blanket ISO string crashed the pg/mysql date-mode mapper.
- **OCC:** string/bigint version increments numerically (`"2"` → `"3"`,
  never `"21"`), exact beyond 2^53.
- **Search:** PostgreSQL LIKE search is `ILIKE` (case-insensitive like
  the other dialects). Explicit strategies validate against the
  dialect (`fts5` sqlite-only, `tsvector` pg-only, `fulltext`
  mysql-only) and refuse loudly instead of silently degrading to
  LIKE; the list FTS fallback no longer masks config errors. MySQL
  `fulltext` is implemented as `MATCH (...) AGAINST (? IN BOOLEAN
  MODE)` with sanitized `+term*` queries; `strategy: "auto"` selects
  it only when `search.fulltext` declares the index.
- **MySQL matched-vs-changed:** a no-op update reporting
  `affectedRows: 0` is re-read with the CAS predicate and reported as
  matched, not a false 409 (setting `CLIENT_FOUND_ROWS` on the
  connection also works and makes the re-read unnecessary).
- **Driver detection:** unidentified drivers (minified Workers
  bundles) get conservative capabilities and a loud warning instead
  of assumed interactive transactions; pass `driver` explicitly.
  `runtime: "workers"` with an unknown driver refuses at define time.
  Synchronous drivers (better-sqlite3/bun-sqlite/sql-js) now run the
  async pipeline inside an explicit serialized BEGIN/COMMIT instead
  of silently escaping their sync transaction callback.
- **Date buckets:** identical labels across dialects; week buckets
  are ISO week-date `2026-W03` everywhere (pg `IYYY-IW`, MySQL
  `%x-%v`, SQLite computed). Buckets use the timezone the value is
  read in (session tz / stored wall-clock); no tenant-tz conversion.
- **Aggregate precision:** Date min/max stays ISO text; decimal and
  bigint metrics keep exact string form instead of rounding through
  `Number`.
- **Cursor NULLs:** keyset pagination over nullable sort columns
  declares NULL placement (ASC NULLS LAST / DESC NULLS FIRST) and
  predicates include the NULL group — rows no longer vanish between
  pages. `findMany` honors `limit: 0` and offset-without-limit on
  every dialect.
- **Error cause chains:** seed helpers and guard-table mapping match
  wrapped driver messages. Import unchanged-detection compares
  Date/ISO, decimal and bigint representations type-aware.
- **Live-conformance fixes (pglite + miniflare D1):** bigint column
  values serialize as exact strings instead of 500ing every response
  (outbox payloads keep them too); guarded CAS writes actually batch
  on real D1 (Drizzle cannot batch raw statements with bound params);
  an explicit sort on an offset first page is honoured and emits
  `nextCursor`, so keyset walks start correctly in "both" mode;
  aggregate min/max of naive pg timestamp text normalizes to ISO.
- **Conformance suite:** `HONOCUBE_DIALECT=sqlite|postgresql|mysql|d1`
  runs the same live scenarios per dialect (skipped by default;
  optional drivers loaded dynamically, never repo dependencies), and
  always-on SQL-generation tests pin bucket/search/order SQL text
  for all three dialects.

### Performance — paved road A

- **Count opt-out:** `pagination: { total: "never" }` or per-request
  `?total=false` skips the list COUNT query (normal, FTS-fallback and
  ranked branches; ranked relation append still runs its local count
  when it needs the offset). Meta omits `total`/`totalPages` instead
  of fabricating them; offset `hasNext` is proved by fetching
  `limit + 1` rows. `total` is now a reserved query parameter, and
  OpenAPI `PaginationMeta.total` is no longer required. Empty cursor
  pages report `hasNext: false, hasPrev: false` — only what the
  extra-row fetch proved. Ranked `meta.total` remains the full match
  count, uncapped by `search.virtualTable.maxCandidates`.
- **Request-scoped capability memoisation:** `getContext` resolves
  once per request and the same appContext snapshot is shared by
  handlers, realtime, custom actions, import and idempotency;
  `auth.getRole` memoises per appContext, `auth.can` per
  appContext + permission for record-independent calls only, and
  adapter factories resolve once per request. Rejections are never
  cached. Capabilities are a request-start snapshot: mid-request
  changes land next request, except SSE re-authorization, which
  deliberately takes a fresh snapshot.
- **FLAC hoist:** record-independent field rules (boolean, role
  array, role string without `auth.can`) evaluate once per
  projection/write batch instead of per row, reusing
  `deniedReadFields` where the caller computed it; function and
  `auth.can` string rules still evaluate per row against the same
  snapshot.
- **SSE serialise-once:** one event fanned out to many streams is
  JSON-encoded once (WeakMap frame cache, byte-identical frames);
  the in-memory event bus indexes subscriptions by resource plus a
  wildcard bucket with tenant/type allow-sets precomputed at
  subscribe time. No `EventBus` interface change.
- **Multi-row insert for safe atomic batch creates:** consecutive
  prepared creates with identical key sets collapse into chunked
  `INSERT ... VALUES (...), (...)` statements when there is no
  relation payload, no outbox enlistment, and the adapter opts in
  via the new optional `insertManyStmt` (driver batch) /
  `insertMany` (transaction) methods — custom adapters without
  them keep per-row inserts. Chunking follows the new
  `AdapterCapabilities.maxParams` budget (D1 100, SQLite 32766,
  PostgreSQL/MySQL 65535, unknown 100): `floor(maxParams /
  columns)` rows per statement, minimum 1. Returned rows map back
  by client id; position mapping is used only when no after-hook
  or audit effect needs per-unit identity, otherwise those units
  fall back per-row. Non-returning dialects (MySQL) collapse only
  client-id rows, re-read by id in one SELECT on the imperative
  path. Import (partial), updates, deletes and relation writes
  are unchanged.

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
  removal). Cache keys include caller policy; denied fields are not
  search-indexed/matched for that caller; import results are
  projected and errors collapsed.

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
  fingerprints include `If-Match`. A shared SQLite/D1 store ships:
  `createSqliteIdempotencyStorage(executor, { table?, now? })` over
  `declareSqliteIdempotencyTable(name?)` (expiry index included),
  accepting a Honocube adapter, a Drizzle SQLite db, or a D1-shaped
  `prepare/bind` binding — atomic upsert claim reclaiming only expired
  rows, owner-only complete/release, 2xx-only caching, JSON-text
  headers/body preserving string-vs-object bodies, and
  `cleanupExpired()`. It is not memory-tagged, so it satisfies the
  workers/node-multi fail-fast policy; the table is deployment-created
  (factory or README DDL) and a missing table fails loudly. Reference
  SQL for hand-rolled stores remains in the `@honocube/api` README.
  (The D1-shaped executor is verified against a fake over libSQL, not
  a live D1 database.)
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
5. If idempotency runs on the shipped SQLite/D1 store, create
   `honocube_idempotency` (schema factory or README DDL, expiry index
   included) before enabling it. Plugins: resolve a tenant per
   request or opt into `tenancy: { mode: "single" }`; currency needs `scope: "global"` +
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
