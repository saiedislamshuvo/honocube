# RFC 0002: Kernel Boundaries and Port-First Persistence

- **RFC Number:** 0002
- **Status:** Architectural intent, implemented in part; see [`implementation-status.md`](./implementation-status.md) for current state
- **Author:** Honocube Core Team
- **Created:** 2026-11-30
- **Amends:** RFC 0001 (scope corrections; see §7)
- **Implementation addendum:** [`implementation-status.md`](./implementation-status.md) — updated 2026-12-08
- **Companion:** [RFC 0003: Package Extraction Roadmap](./0003-package-extraction-roadmap.md)
- **2026-12-09 amendment:** `examples/crm` was experimental and has been removed (issue #380). Standalone example applications and experimental consumers must live outside this repository. The earlier §4.5 direction and its historical CRM entry are superseded.

---

## 1. Why this RFC exists

Honocube's identity is settled:

> **Honocube is the kernel of an ERP software builder** — a lightweight, type-safe
> resource framework (`@honocube/api`) plus a headless admin data layer
> (`@honocube/core` / `@honocube/ui` / `@honocube/app`). ERP modules are built
> *on top of* the kernel, never *inside* it.

An audit of PRs #113–#201 (2026-11-16/17) found the boundary had blurred: domain
features (warehouse scanning, invoice/packing-slip print layouts, master-data
sync), external integrations (email, FX, DNS), and ops products (backup) landed
inside the framework; several features were duplicated between packages; several
were shipped as stubs or fabrications; and every table-owning feature expected
consumers to invent tables to match an undocumented column contract inside a
6,900-line `factory.ts`.

The boundary questions that kept coming up — *"should impersonation live here?"*,
*"should the activity log be in the core package?"*, *"what about social
integration?"* — are all the same question. This RFC answers it once, with a
mechanism (the port system) rather than a list of exceptions.

## 2. Principles

These are binding. A change that violates one of these is out of scope for
honocube regardless of how useful it is.

### P1 — The kernel imposes zero schema

`@honocube/api` never owns, creates, requires, or documents a database table.
It only *reads and writes consumer domain tables* (resource tables, relation
tables) through the `DatabaseAdapter`. Anything that needs persistence of its
own — an activity log, an outbox row, a notification — lives outside the kernel.

### P2 — Port-first persistence (the Better Auth pattern)

**No package may force a consumer to create tables.** Persistence is always
behind a repository port. This is the pattern Better Auth uses, and honocube
adopts it for every optional package:

1. **Port** — the package defines a small repository interface
   (e.g. `AuditLogStore`, `OutboxStore`, `NotificationStore`). All feature logic
   depends only on the port.
2. **Adapters** — the package ships reference adapters:
   - `createMemoryXStore()` — in-process, for tests and demos.
   - `createDrizzleXStore({ db, table })` — production Drizzle adapter.
   - adapters may also be written by the consumer against *existing* tables
     (see strangler-fig note below).
3. **Schema is generated, never invented** — the package's expected row shape is
   defined **once**, in the package, as a schema factory
   (e.g. `declareAuditTable()`) plus checked-in per-dialect `schema/` output,
   consumable through the consumer's normal drizzle-kit flow. A
   `honocube generate` CLI (the `@better-auth/cli generate` equivalent) is added
   later as a thin composer over those factories. Consumers never
   reverse-engineer column names from framework internals.
4. **Bring-your-own is first-class** — a consumer pointing the port at their own
   tables (legacy ERP migration / strangler fig, RFC 0001 §3) must work without
   forking the package.
5. **Unmounted = zero cost** — a package that is not registered contributes no
   routes, no state, no imports on the hot path.

The kernel's existing ports (`AppCache`, `AppStorage`, `RateLimitStore`,
`IdempotencyStorage`, `NamingSeriesCounter`, `audit.store`, `outbox.sink`) are
already the right shape. This principle extends that shape to every feature and
removes the remaining hard-coded table config expectations
(`audit.table`, `outbox.table`, `webhooks.deliveryTable`).

### P3 — External integrations are ports; implementations delegate

Auth, email, FX rates, DNS, background jobs, realtime transport are **not**
honocube code. The kernel (or a thin package) defines a port; a well-known
library or service implements it. The canonical example:

- **Auth — including impersonation, sessions, 2FA, OAuth — is Better Auth.**
  The kernel only resolves *who is calling* via an `AuthPort`
  (`{ id, roles, tenantId }`). Honocube must not ship its own session, password,
  2FA, or impersonation machinery. The hand-rolled impersonation manager
  (`packages/api/src/impersonation/`) is to be deleted, not extracted (its
  stateless mode trusts client headers and falls back to a superadmin user).

### P4 — No domain nouns in the framework

Invoices, packing slips, warehouses, company hierarchies, POS, payments,
coupons, helpdesk — these belong to domain packs and examples. A generic
mechanism (print templates, scan-input fields, tree views) may exist in the
admin kit; a named business document may not.

### P5 — Progressive disclosure is real

A Tier-1 CRUD app (RFC 0001 §4) must install, boot, and serve resources without
loading a single optional package. No module is woven into `factory.ts` at build
time. Features register explicitly; `factory.ts` returns to being a kernel.

### P6 — Honesty over demos

A missing feature is better than a fake one. No stub actions that return
`{ dispatched: true }` without dispatching, no fabricated backup sizes/checksums,
no simulated DNS verification, no hard-coded exchange rates. If it is not real,
it is removed or clearly marked experimental and disabled by default.

## 3. The port system in detail (P2)

### 3.1 Anatomy of an optional package

```
packages/audit/
  src/
    types.ts          # AuditEntry, column contract (single source of truth)
    store.ts          # AuditLogStore port + createMemoryAuditLogStore()
    drizzle.ts        # createDrizzleAuditLogStore({ db, table })
    schema.ts         # declareAuditTable() — generated-able Drizzle DDL
    feature.ts        # createAuditFeature({ store, ... }) — logic + routes
    ui/               # optional admin pieces (audit trail view, etc.)
  schema/             # generated per-dialect SQL (checked in, regenerable)
```

Registration is always explicit and side-effect free:

```ts
const app = createApp({
  resources: [...],
  features: [
    createAuditFeature({ store: createDrizzleAuditLogStore({ db, table: auditLog }) }),
  ],
});
```

### 3.2 Generation, not instruction

- The column contract lives in `types.ts` + `schema.ts` of the package only —
  the `declareXTable()` factory **is** the single source of truth (decision 1,
  §8). Checked-in per-dialect `schema/` output is generated from it.
- Consumers either import the factory into their own Drizzle schema (and run
  their existing drizzle-kit) or run `honocube generate <feature>
  --dialect=postgres --out=./db/schema` (CLI lands in Phase 6; idempotent and
  diff-friendly).
- The generator has **two flavors**:
  1. **Package schema** — audit, webhooks, notifications, … (this section).
  2. **Derived artifacts** — DDL computed from consumer resource config, e.g.
     FTS5 virtual tables / PG `tsvector` columns from `ResourceConfig.search`.
     Same CLI, same contract rule; the contract lives next to the search engine
     code that consumes it.
- Docs describe the *factory/generator* and the *port*, never a hand-written
  "create this table with these columns" chapter that can drift.

### 3.3 What "not forcing tables" means in practice

A consumer must be able to do each of these without writing DDL:

1. Use the feature with the in-memory adapter (tests, demos).
2. Run the generator and get a correct, adapter-matching table.
3. Point the port at tables that already exist (legacy migration).
4. Point the port at a non-SQL store (KV/Redis/API) by implementing the port.

If a feature cannot be expressed this way, it is not ready to be a package.

### 3.4 The one deliberate exception: the outbox seam

Recording an event *inside the caller's transaction* is transactional coupling
to the consumer's database and belongs in the kernel as a **seam** only: on
mutation, the kernel emits an `OutboxRecord` to a configured `outbox.sink` port
(within the active transaction). Storing outbox rows, retrying them, signing and
dispatching webhooks, and logging deliveries are all package concerns
(`@honocube/webhooks`), behind their own `OutboxStore` / `DeliveryStore` ports.
The kernel ships no outbox table config — only the sink callback.

## 4. Boundary tables

### 4.1 Stays in the kernel (`@honocube/api`)

| Capability | Why it is kernel |
|---|---|
| `defineResource` / CRUD / batch strategies | the product |
| Relations (one/many/pivot) + child sync | consumer domain tables only |
| Standard Schema validation | already decoupled (good) |
| Query: filter, pagination, `with` depth, slug endpoints | the product |
| Search SQL builders (FTS5 / tsvector / fulltext) | implements `ResourceConfig.search`; no own tables (virtual-table DDL is generated, see §3.2) |
| Optimistic concurrency (one shared helper — dedupe first) | core CRUD concern |
| Computed/virtual fields | core query concern |
| Naming series (counter behind `NamingSeriesCounter` port) | numbering is a kernel primitive for ERP documents |
| Workflow **state machine** (statuses, field permissions, parent locks) | operates on consumer tables; no own schema |
| Tenancy scoping hooks + RBAC `authorize()` hook | **hooks only** — no user/role model, no auth vendor |
| Event bus + outbox **seam** (`outbox.sink`) | see §3.4 |
| Idempotency / rate limiting / cache / storage | already ports |
| `AuthPort` (resolve actor `{id, roles, tenant}`) | the only auth the kernel knows |
| OpenAPI 3.1 + end-to-end type sharing (`hc<AppType>`) | contract surface |
| `@honocube/api/testing` (as a dev-only export, not runtime) | kernel QA |

### 4.2 Kernel ports (the complete list)

| Port | Replaces |
|---|---|
| `AuthPort` | hand-rolled impersonation; Better Auth implements |
| `EmailPort` | hand-rolled template engine + sending |
| `FxRatePort` | hard-coded `DEFAULT_EXCHANGE_RATES` |
| `DnsProviderPort` | simulated domain verification |
| `QueuePort` (RFC 0001 `AppQueue`) | — (new; Cloudflare Queues / BullMQ / PgBoss) |
| `TransportPort` (realtime) | platform WebSockets / Pusher / Ably / SSE |
| `outbox.sink` | `outbox.table` config |
| `audit.store` | `audit.table` config (retained as convenience adapter) |
| `AppCache`, `AppStorage`, `RateLimitStore`, `IdempotencyStorage`, `NamingSeriesCounter` | already correct — keep |

### 4.3 Extracted packages (each: port-first, own generated schema, explicit mount)

| Package | Replaces (today) | Ports it defines | Delegation notes |
|---|---|---|---|
| `@honocube/audit` | `api/src/audit`, `api` factory audit routes, `core/src/audit` re-export | `AuditLogStore` | activity/audit trail — the canonical "must not be core" example |
| `@honocube/webhooks` | `api/src/utils/webhooks.ts`, `api/src/webhooks/`, `core/src/webhooks` re-exports | `WebhookEndpointStore`, `DeliveryStore`, (internal) `OutboxStore` | one webhook system only (dedupe first); named for the user-facing capability — the kernel seam keeps its pattern name `outbox.sink` and the docs say "implements the transactional outbox" |
| `@honocube/custom-fields` | `api/src/custom-fields`, `core/src/custom-fields` | `CustomFieldDefStore` | runtime field defs |
| `@honocube/notifications` | `api/src/notifications`, `core/src/notifications` | `NotificationStore`, `NotificationRuleStore`, `ChannelSender` ports | email/slack/telegram/sms senders are adapters, not built-ins |
| `@honocube/automation` | `api/src/automation`, `core/src/automation` | `AutomationRuleStore`, `AutomationRunStore` | low-code rules product; stub actions (`webhook_post`, `create_record`) must become real or be removed first (P6) |
| `@honocube/media` | factory upload paths, `core/src/media/zip-ingest.ts`, app media library | `MediaAssetStore` + `AppStorage` | ZIP via fflate/jszip (P3), not hand-rolled |
| `@honocube/import` | factory import path, `core/src/import/csv.ts` | `ImportJobStore` | CSV/TSV in kernel-adjacent utils; async chunked jobs (RFC 0001 v2.4) live here; "Excel" naming dropped until a real xlsx adapter exists (P6) |
| `@honocube/currency` | `api/src/currency`, `core/src/currency` (drifted duplicates) | `CurrencyStore`, `FxRatePort` | rates from an API adapter; formatting via `Intl` |
| `@honocube/domains` | `api/src/domains`, `core/src/domains` | `TenantDomainStore`, `DnsProviderPort` | real DNS verification via provider adapter |
| `@honocube/email` | `core/src/email/templates.ts`, app email-template UI | `EmailTemplateStore`, `EmailPort` | templates are data; sending is delegated |
| *(deleted)* impersonation | `api/src/impersonation`, `core/src/impersonation` | — | **Better Auth** (admin/impersonation plugin). No honocube package |
| *(deleted)* backup | `api/src/backup`, `core/src/backup` | — | the fabricated implementation, routes and UI are removed (Phase 1.6); replaced by a docs **ops recipe** for platform-native backups (D1 export, pg_dump, R2/S3 versioning). A community package may follow later if demand appears |

### 4.4 Delegated to external libraries (never reimplemented)

| Concern | The external home |
|---|---|
| Auth, sessions, 2FA/TOTP (issue #153), OAuth, **impersonation** | **Better Auth** + plugins |
| Email delivery | Resend / SES / nodemailer / Postmark |
| FX rates | openexchangerates-style API adapters |
| PDF generation | pdf-lib or print-CSS pipelines |
| Barcode / QR | zxing, `qrcode` |
| Charts | Recharts / ECharts / Visx |
| Rich text | TipTap / Lexical / ProseMirror |
| ZIP | fflate / jszip |
| DNS / domains | Cloudflare API / ACME / DNS provider APIs |
| Background jobs | Cloudflare Queues / BullMQ / PgBoss (behind `QueuePort`) |
| Realtime transport | Durable Objects / Pusher / Ably (behind `TransportPort`) |
| Social integration, AI copilot, payment gateways, couriers… | separate products — never honocube |

### 4.5 Domain packs and examples (the ERP-builder layer)

Domain packs may live in future `@honocube/pack-*` packages. Standalone example
applications and experimental consumers live outside this repository. They
demonstrate the kernel's ceiling (references: dasherp, forkify,
scalius-commerce-lite, infinityerp, trusttech):

- Invoice / packing-slip / receipt **print templates** (generic print engine may
  exist in `@honocube/app`; the document layouts do not)
- Warehouse pick & pack scan-verification widget
- Multi-company holding hierarchy + master-data sync views
- CRM application — historical `examples/crm` reference removed in #380; any replacement acceptance app remains standalone outside the repository
- Payments, couriers, POS, helpdesk, SaaS plans — apps, not framework

### 4.6 The social-integration test

When a new feature is proposed, ask:

1. Does it need its **own tables**? → package (P2), not kernel.
2. Does it talk to an **external service or vendor**? → port + adapter (P3), not kernel.
3. Does it name a **business document or physical operation**? → domain pack (P4).
4. Would a **minimal CRUD app** need it to boot? → if no, it is not kernel (P5).

Social integration fails 2 and 3, so it is out. Warehouse scanning fails 3.
Impersonation fails 2. The activity log fails 1. All of them are out of the
kernel for the same structural reason.

## 5. Target architecture

```
                 @honocube/contracts
              (shared types only, zero runtime)
                         │
    ┌────────────────────┴─────────────────────┐
    │  @honocube/api — THE KERNEL              │
    │  resources · CRUD · relations · query/   │
    │  search · validation · OCC · naming ·    │
    │  workflow states · tenancy/RBAC hooks ·  │
    │  event bus + outbox seam · AuthPort ·    │
    │  storage/cache/queue/email/fx/dns ports  │
    │  ZERO schema · ZERO vendors              │
    └────────────────────┬─────────────────────┘
                         │ explicit mount, port-first, generated schema
     @honocube/audit · webhooks · notifications · automation
     custom-fields · media · import · currency · domains · email
                         │
     Auth = Better Auth (adapter recipe) — not honocube code
                         │
     @honocube/core (truly headless — types via contracts only)
     @honocube/ui (primitives; charts/barcode → ui-extras or libraries)
     @honocube/app (shell, view matrix, generic field kit)
                         │
     domain packs / examples: invoicing · inventory · warehouse ·
     print templates · master-data · CRM showcase
```

## 6. Violations to reject in review

- A PR that adds a table config (`x.table`) to `AppConfig` — it belongs in a package port (P1/P2).
- A PR that imports a vendor SDK into `@honocube/api` — it belongs behind a port (P3).
- A PR whose UI hard-codes business documents or brand strings (e.g. the
  `"HonoCube Enterprise Report"` PDF footer) into generic components (P4).
- A PR that adds admin routes to `factory.ts` for an optional feature (P5).
- A stub, simulated, or fabricated implementation merged as done (P6).

## 7. Relationship to RFC 0001

RFC 0001's comparative audit and progressive-disclosure tiers remain valid.
This RFC corrects two things:

1. **Persistence**: RFC 0001 allowed `audit.table` / outbox tables as app config
   inside `@honocube/api`. RFC 0002 replaces that with ports + packages (P1/P2).
2. **Admin packaging**: RFC 0001 proposed `@honocube/admin-core` + theme packages.
   Reality shipped `@honocube/core` + `@honocube/app` + `@honocube/ui`. RFC 0002
   keeps those package names but re-states the rule that `@honocube/core` must be
   runtime-free of `@honocube/api` (today it re-exports api managers in 7 files)
   and that themes follow the pluggable contract in RFC 0001 §3.

RFC 0001's phased roadmap (§7) is superseded by RFC 0003 where they conflict.

## 8. Decisions (resolved 2026-11-30)

1. **Schema generation — factories now, CLI later.** The day-one source of truth
   is the package schema factory (`declareXTable()` + checked-in per-dialect
   `schema/` SQL), consumable through the consumer's existing drizzle-kit flow.
   The `honocube generate` CLI lands in Phase 6 as a thin composer over those
   factories. **FTS virtual tables are the second flavor of the same generator**
   ("derived artifacts" computed from `ResourceConfig.search`: FTS5
   virtual-table DDL, PG `tsvector` columns/indexes) — confirmed.
2. **Versioning — hybrid.** The kernel family (`@honocube/contracts`, `api`,
   `core`, `ui`, `app`) shares one version train; optional packages version
   independently (changesets). The `@honocube/api` peer range is the
   compatibility contract.
3. **Package naming — `@honocube/webhooks`.** Named for the user-facing
   capability (endpoints, HMAC signing, retries, delivery log), matching the
   admin UI language and ecosystem convention. The kernel seam keeps its
   pattern name (`outbox.sink`); the package docs state that it implements the
   transactional outbox pattern. `@honocube/outbox` is not used as a package
   name.
4. **Backup — delete + ops recipe.** The fabricated implementation, routes and
   UI are removed in Phase 1.6; Phase 6 adds a docs recipe for platform-native
   backups (D1 export, pg_dump, R2/S3 versioning). A community package may
   follow later if demand appears — that would be a promotion, not a
   resurrection.
5. **FTS virtual tables** — folded into decision 1: yes, generated DDL via the
   same generator, as derived artifacts.
6. **UI specials leave `@honocube/ui` (2.5)** — the interactive chart
   components (~1,015 lines of hand-rolled SVG) and the hand-rolled
   barcode/QR encoders move out of the "unopinionated shadcn primitives"
   package into **`@honocube/ui-extras`** during the Phase 5 admin split, with
   delegation to real libraries (Recharts / qrcode) as the eventual end state
   per P3. Decision recorded here so Phase 5 does not re-litigate it; the move
   itself is intentionally deferred to Phase 5 with the rest of the admin
   split.
