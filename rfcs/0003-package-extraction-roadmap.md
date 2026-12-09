# RFC 0003: Package Extraction Roadmap

- **RFC Number:** 0003
- **Status:** Architectural intent, implemented in part; see [`implementation-status.md`](./implementation-status.md) for current state and remaining package work
- **Author:** Honocube Core Team
- **Created:** 2026-11-30
- **Implements:** [RFC 0002: Kernel Boundaries and Port-First Persistence](./0002-kernel-boundaries.md)
- **Companion addendum:** [`implementation-status.md`](./implementation-status.md) — updated 2026-12-08
- **Supersedes:** RFC 0001 §7 (phased roadmap) where they conflict
- **2026-12-09 amendment:** #380 removed the experimental `examples/crm` workspace. Standalone examples must live outside this repository; promotion of an in-repo CRM is no longer planned.

---

## 1. Goal

Turn the current monolith — where every enterprise feature is woven into
`packages/api/src/core/factory.ts` (6,900 lines), many features are duplicated
across `api` and `core`, and several are stubs or fabrications — into the
architecture of RFC 0002:

- a kernel with **zero schema and zero vendors**,
- optional packages that are **port-first and never force tables** (Better Auth
  pattern),
- admin packages that are layering-clean,
- domain features moved to packs/examples,

so honocube becomes a credible **kernel of an ERP software builder**.

Each phase is independently shippable and leaves `main` releasable. No phase
requires a big-bang rewrite. Nothing starts until this RFC is accepted.

## 2. Sequencing principles

1. **De-duplicate and de-fake before moving code.** Extracting a duplicated or
   fabricated module just relocates the debt.
2. **Contracts before extractions.** Shared types get one home
   (`@honocube/contracts`) before packages are split, or every extraction
   re-copies them.
3. **One module per PR**, per the AGENTS.md workflow. The order below is the
   order of increasing coupling to `factory.ts`.
4. **Kernel shrinks every phase.** A phase that grows `factory.ts` is wrong.
5. **Verify every phase** with `yarn turbo run build && check-types`,
   `yarn workspace @honocube/api test`, and the RFC 0001 §6 regression matrix
   (promoted to CI in Phase 6).

## 3. Phases

### Phase 0 — Freeze and codify the boundaries

*No feature work. Documentation and decisions only.*

| # | Task | Output |
|---|---|---|
| 0.1 | Freeze new feature merges until Phase 1 lands | agreement |
| 0.2 | Land RFC 0002 + this RFC | `rfcs/0002-kernel-boundaries.md`, `rfcs/0003-package-extraction-roadmap.md` |
| 0.3 | Extract the review checklist from RFC 0002 §6 into the PR template / AGENTS.md | PR template |
| 0.4 | Reconcile stale contracts: AGENTS.md (factory size, "only `packages/api` is published", commit scopes `api,docs,ui` vs actual `app,core,api,app`), README package list | docs match reality |
| 0.5 | Resolve the ghost issues: #136 (AI copilot) and #153 (2FA/TOTP) were closed with zero code — reopen as "delegate" or close as wontfix pointing at Better Auth plugins / separate product | issue hygiene |

**Exit criteria:** RFCs merged; PR template carries the §6 rejection rules; no
open question in RFC 0002 §8 blocks Phase 1.

### Phase 1 — Stop the bleeding (de-duplicate and de-fake)

*Still one repo, no package moves. Every item is a bug-fix class change.*

| # | Finding (audit) | Action |
|---|---|---|
| 1.1 | Inline FK creation built twice (PRs #176 `async-combobox.tsx` vs #196 `foreign-key-selector.tsx` + orphan `inline-entity-creation-dialog.tsx`) | keep one flow, delete the orphan path and its dead export |
| 1.2 | Two webhook systems (`api/src/utils/webhooks.ts` outbox pipeline vs `api/src/webhooks/manager.ts` registry + duplicate delivery logs) | keep the outbox pipeline; fold the manager into it (extraction target in Phase 3 becomes one package) |
| 1.3 | OCC inlined in ~6 places in `factory.ts` (update, bulk-update ×2, delete, bulk-import) | one shared helper; client ETag helpers stay in `core/src/concurrency` |
| 1.4 | Currency/backup/impersonation types + helpers duplicated core ↔ api (currency constants already drifted) | single definition per type; interim home `packages/api/src/types.ts` until Phase 2 |
| 1.5 | Template interpolation duplicated (`core/email/templates.ts` vs `api/notifications/rules.ts`) | one util in `api/src/utils` |
| 1.6 | **Backup fabricates data** (hardcoded sizes, `Math.random()` checksum — `backup/manager.ts:190,205`) | **delete the feature** (implementation, routes, UI) per RFC 0002 §8.4; ops recipe documentation lands in Phase 6 |
| 1.7 | **Automation stub actions** `webhook_post` / `create_record` return success without acting (`automation/engine.ts:169–193`) | implement via the outbox/resource APIs or remove the actions |
| 1.8 | Simulated DNS verification, hard-coded FX rates | replace with port + clearly-invalid default (feature refuses to pretend) |
| 1.9 | Unauthenticated admin routes: `/audit-logs` POST + `/audit-logs/clear`, `/notifications*`, `/custom-fields*`, `/automations*`, `/webhooks*` | every admin route passes the same `authorize` hook as `/backups*` |
| 1.10 | Impersonation stateless mode trusts client headers + superadmin fallback | disable stateless mode by default; full removal in Phase 4 |
| 1.11 | `"HonoCube Enterprise Report"` PDF footer; warehouse-flavored defaults in generic widgets | generic defaults only (P4) |
| 1.12 | Naming vs reality: "CSV and Excel import" (no xlsx), "WebSocket event bus" (SSE + in-memory) | rename commits/docs/exports to what is true (P6) |
| 1.13 | Dev-only `testing` harness exported from the runtime entrypoint | export via `./testing` only |

**Exit criteria:** no duplicated subsystems; no fabricated/stub behavior left;
all admin routes authorized; names match behavior; tests + typecheck green.

### Phase 2 — Contracts and layering

| # | Task | Detail |
|---|---|---|
| 2.1 | Create `@honocube/contracts` | type-only package holding the 34 shared core↔api names (`WorkflowConfig`, `RealtimeEvent`, `ErrorEnvelope`, `PaginationMeta`, `ComputedFieldConfig`, `AuditFieldDiff`, …) plus all RFC 0002 §4.2 ports |
| 2.2 | Break `core → api` runtime imports | today `core/src/{audit,automation,custom-fields/runtime,domains/types,notifications/rules,webhooks,views/types}` import `@honocube/api` while `core/package.json` declares no dependency on it. Re-export shims move to the owning package or become type-only imports from `@honocube/contracts` |
| 2.3 | `@honocube/core` charter enforced | "pure headless data layer": no server runtime, no business logic (the email template engine and zip-ingest leave in Phase 3/5) |
| 2.4 | Theme contract made real | per RFC 0001 §3: `@honocube/ui` stays primitives; document the theme-slot contract; `theme-dense` becomes a follow-up package or example |
| 2.5 | Split UI specials | charts (1,015 ln) and barcode/QR encoders move out of `@honocube/ui` primitives into `@honocube/ui-extras` or delegate to Recharts/qrcode (P3) — decide once, implement in Phase 5 if not trivial |

**Exit criteria:** `packages/core` typechecks with zero imports of
`@honocube/api`; `@honocube/contracts` is the only shared type home; CI fails on
regression of that rule (simple lint boundary check).

### Phase 3 — Extract table-dependent modules (port-first)

One PR per package. Each extraction follows the same recipe:

1. Move logic out of `factory.ts` / `api/src/<module>` into the package.
2. Define the package's **repository port(s)** (RFC 0002 §3.1).
3. Ship `createMemoryXStore()` + `createDrizzleXStore()` + `schema.ts` with the
   `declareXTable()` factory as the single column contract (RFC 0002 §8.1) and
   per-dialect `schema/` output checked in — consumer-drizzle-kit-ready from
   day one; the `honocube generate` CLI only composes these later (Phase 6).
4. Replace `AppConfig` table options (`audit.table`, `outbox.table`,
   `webhooks.deliveryTable`) with the package registration API; keep temporary
   deprecated shims for one minor version if needed.
5. Move the module's admin UI from `factory.ts` routes / `@honocube/app` views
   into the package's `ui/` with explicit registration.
6. Register nothing by default (P5).

**Extraction order** (least coupled first):

| Order | Package | Ports | Notes |
|---|---|---|---|
| 3.1 | `@honocube/audit` | `AuditLogStore` | the activity log — the canonical example; keep the in-kernel `audit.store` seam |
| 3.2 | `@honocube/webhooks` | `WebhookEndpointStore`, `DeliveryStore`, (internal) `OutboxStore` | built on the kernel's `outbox.sink` seam (RFC 0002 §3.4); single webhook system post-1.2; package named for the user-facing capability (RFC 0002 §8.3) |
| 3.3 | `@honocube/custom-fields` | `CustomFieldDefStore` | validation hook stays callable from the kernel's create/update path via consumer config |
| 3.4 | `@honocube/notifications` | `NotificationStore`, `NotificationRuleStore`, `ChannelSender` | `email|slack|telegram|sms` senders are adapters only |
| 3.5 | `@honocube/automation` | `AutomationRuleStore`, `AutomationRunStore` | only after 1.7 made its actions real |
| 3.6 | `@honocube/media` | `MediaAssetStore` (+ existing `AppStorage`) | zip ingest rewritten on fflate/jszip; moves out of `core` |
| 3.7 | `@honocube/import` | `ImportJobStore` | CSV/TSV parsing shared via `@honocube/contracts` utils; async chunked jobs per RFC 0001 v2.4 |
| 3.8 | `@honocube/currency` | `CurrencyStore`, `FxRatePort` | merge the drifted core/api copies first |
| 3.9 | `@honocube/domains` | `TenantDomainStore`, `DnsProviderPort` | real verification behind the port |
| 3.10 | `@honocube/email` | `EmailTemplateStore`, `EmailPort` | template engine leaves `core` |

**Explicit non-goals of Phase 3:** auth (Phase 4), backup (already deleted in
1.6; ops recipe is Phase 6 documentation), domain widgets in the UI (Phase 5).

**Exit criteria:** `factory.ts` contains no module admin routes (target: back to
≈1,500–2,500 lines of pure kernel); `yarn workspace @honocube/api test` green;
a Tier-1 CRUD app boots with zero packages; every package demonstrates the four
consumer modes of RFC 0002 §3.3 in its tests (memory, generated schema,
bring-your-own table, custom port impl).

### Phase 4 — Auth decoupling (Better Auth)

| # | Task |
|---|---|
| 4.1 | Define `AuthPort` in `@honocube/contracts`: resolve request → `{ id, roles?, tenantId? }` (+ optional `can(action, resource)` hook) |
| 4.2 | Delete `api/src/impersonation` and `core/src/impersonation` (per RFC 0002 §4.3 — deleted, not extracted) |
| 4.3 | Ship a Better Auth adapter recipe: docs page + thin `@honocube/auth-better-auth` adapter (or a docs-only recipe if the adapter is trivial) |
| 4.4 | Document impersonation, 2FA/TOTP (issue #153), OAuth as Better Auth plugins with a worked example |
| 4.5 | Audit remaining code for auth-shaped assumptions (actor resolution in audit metadata, tenancy header parsing) and route them through `AuthPort` |

**Exit criteria:** honocube contains zero session/password/2FA/impersonation
logic; a Better Auth app can mount a honocube API with a ~20-line adapter.

### Phase 5 — Admin split and domain extraction

| # | Task |
|---|---|
| 5.1 | Print layouts (`print-document.tsx` invoice/packing-slip/receipt, `pdf-engine.ts` domain sections) → domain pack `@honocube/pack-documents` or a standalone external example; generic print engine stays in `@honocube/app` (pdf generation delegated per P3) |
| 5.2 | Warehouse scan-verification widget → a standalone external example or `@honocube/pack-inventory`; generic scanner hooks stay |
| 5.3 | Company-hierarchy tree + master-data-sync dialog → `@honocube/pack-org` or a standalone external example |
| 5.4 | Currency-desk widgets follow `@honocube/currency` (3.8) |
| 5.5 | `@honocube/core` final charter check: view prop types in `core/src/views/types.ts` (1,550 ln) slim down — UI props belong to `app`/`ui`; contracts stay in `contracts` |
| 5.6 | Keep experimental CRM applications standalone outside this repository; the in-repo example was removed in #380 (RFC 0002 §4.5 amendment) |

**Exit criteria:** no business-document strings in `ui`/`core`/`app` generic
paths; package composition is verified by an executable application built from
kernel + packages + packs. Verification claims remain scoped to tested behavior.

### Phase 6 — Docs, CI, release policy

| # | Task |
|---|---|
| 6.1 | Document every package: purpose, ports, adapters, generator, registration, UI |
| 6.2 | RFC 0001 §6 regression matrix becomes CI for the kernel (categories A–D) |
| 6.3 | Boundary lint: forbid `@honocube/api` imports in `@honocube/core`, forbid new `*.table` config in `AppConfig`, forbid vendor SDKs in the kernel |
| 6.4 | Apply the **hybrid versioning** model (RFC 0002 §8.2): one version train for `contracts/api/core/ui/app`, independent versions for optional packages via changesets; publish policy documented for the human release step |
| 6.5 | Update llm.txt / AI integration guide and the v2 migration notes for the new layout |
| 6.6 | Ship the `honocube generate` CLI as a thin composer over the `declareXTable()` factories (both flavors: package schema + derived artifacts such as FTS virtual tables — RFC 0002 §3.2, §8.1) |
| 6.7 | Write the **backup ops recipe** docs page (D1 export, pg_dump, R2/S3 versioning) — the replacement for the deleted backup feature (RFC 0002 §8.4) |

## 4. End-state definition of done

Honocube is "the kernel of an ERP software builder" when all of the following hold:

1. `@honocube/api` has **zero tables, zero vendors, zero domain nouns** (RFC 0002 P1–P4).
2. Every optional feature is a package with **ports + memory adapter + generated
   schema + bring-your-own** (P2), and none of them is mounted unless asked (P5).
3. Auth is **Better Auth** (or any `AuthPort` impl) — honocube has no
   impersonation/session/2FA code (P3).
4. `@honocube/core` is runtime-clean of the api package; themes are pluggable.
5. A Tier-1 CRUD app boots with the kernel alone; a standalone ERP-class app
   is assembled from kernel + packages + packs, with **no forked framework code**.
6. No stub, fabricated, or simulated behavior ships as done (P6).
7. The kernel regression matrix runs in CI on every PR.

## 5. Risk register

| Risk | Mitigation |
|---|---|
| Extraction breaks existing consumers of `AppConfig.audit.table` etc. | one-minor deprecation shims in Phase 3 recipes; changelog per package |
| `factory.ts` refactor regresses mutation semantics (OCC, scope, softDelete) | Phase 1.3 centralizes OCC first; RFC 0001 §6 matrix runs before/after each extraction |
| Package sprawl (ten tiny packages to maintain) | extraction list is closed (RFC 0002 §4.3); new features must pass the social-integration test (§4.6) and default to examples |
| Better Auth adapter drift as Better Auth evolves | keep adapter thin (docs recipe preferred); `AuthPort` is the only contract honocube owns |
| Scope creep back into the kernel during extraction | RFC 0002 §6 rejection rules in the PR template; "kernel shrinks every phase" |

## 6. Immediate next steps (after this RFC is accepted)

1. Phase 0.3–0.5 (docs/issue hygiene) — small, safe PRs.
2. Phase 1.1–1.3 (de-duplication trio) as the first code PRs.
3. Phase 1.6–1.8 (remove fakes) before any extraction — P6 has no exceptions.
