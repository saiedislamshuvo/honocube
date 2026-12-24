# The Package Map

Honocube is a **kernel with an orbit** (RFC 0002). This page is the map — what each package is, and the versioning policy (RFC 0003 Phase 6.1/6.4).

:::warning Unreleased main
These docs describe the current `main` branch, which is **not yet
published**. npm `latest` for `@honocube/api` is **2.0.2**, and the
other `@honocube/*` packages and APIs described here are not yet on
npm — install commands will not fetch the code these pages describe
until the next release. To try `main`, clone the monorepo and use
the workspace packages; expect breaking changes before release.
:::

---

## The map

| Layer | Package | What it is |
|---|---|---|
| **Shared contracts** | `@honocube/contracts` | Types, ports (`AuthPort`, `EmailPort`, `FxRatePort`, `DnsProviderPort`, `TransportPort`), pure helpers. **Zero dependencies, zero state.** The one definition site. |
| **Kernel** | `@honocube/api` | Resources, CRUD, relations, query/search, validation, OCC, naming series, workflow state machines, tenancy/RBAC hooks, event bus + outbox seam. **Zero schema, zero vendors** — everything external is a port. |
| **Admin (headless)** | `@honocube/core` | Collection/form/table state machines, routing, theme-slot contracts. Never imports api runtime (locked by test). |
| **Admin (UI)** | `@honocube/ui` | Unopinionated shadcn/Radix primitives. |
| | `@honocube/ui-extras` | Opt-in charts, barcode/QR fields + scanner widgets, analytics cards. Not imported by core/app. |
| | `@honocube/app` | Generic workspace shell + collection views. Depends only on core/ui — no plugin, chart, or domain-pack hard dependency; not a turnkey app. |
| **Plugin packages** | `@honocube/audit` | Activity log (`AuditLogStore`) |
| | `@honocube/webhooks` | Outbox + delivery pipeline + endpoint registry |
| | `@honocube/metadata` | Per-resource metadata (`metadata: true`): typed definitions + per-record values in `<resource>_metadatas` tables |
| | `@honocube/notifications` | Rules engine + channel adapters (`ChannelSender`) |
| | `@honocube/automation` | Workflow automation (rules/runs ports, real actions) |
| | `@honocube/media` | Media metadata + bulk ZIP ingest (fflate) |
| | `@honocube/import` | CSV/TSV parser, FK-resolution executor |
| | `@honocube/currency` | Currency catalog + FX (no shipped rates) |
| | `@honocube/domains` | Multi-tenant domain routing + honest DNS verification |
| | `@honocube/email` | Email template engine + `EmailPort` sending |
| | `@honocube/jobs` | Background jobs — `defineJob`/`enqueue` over a pluggable `QueueAdapter` (Cloudflare Queues + in-memory); no routes, no UI, no tables |
| **Domain packs** | `@honocube/pack-erp` | ERP widgets: `./documents`, `./inventory`, `./org`, `./finance` |
| **Auth** | *(a port, not a package)* | Honocube ships no auth. Fill `AppConfig.auth` yourself — [bring your own auth](../core-concepts/auth.md#bring-your-own-auth) — or follow the [Better Auth recipe](./better-auth.md) |
| **Tooling** | `@honocube/cli` | Optional helper; the documented path for plugin tables is copying the per-dialect gist from the [feature-tables guide](./feature-tables.md) into your own schema/migration |

Plugin packages mount through one seam:

```ts
createApp({
  adapter,
  // Any auth impl fills this — see "Bring your own auth" in core-concepts/auth
  auth: { resolve: myResolveHook, getRole: (ctx) => ctx.user?.role },
  plugins: [
    createAuditPlugin({ store }),
    createWebhookPlugin({ endpoints, endpointStore, outboxStore, deliveryStore }),
    // … nothing is mounted unless listed (RFC 0002 P5)
  ],
});
```

**One package per plugin, UI behind a subpath.** Plugin screens live in
the owning plugin package — `@honocube/audit/ui`, `@honocube/webhooks/ui`,
`@honocube/automation/ui`, `@honocube/notifications/ui`,
`@honocube/email/ui`, `@honocube/domains/ui`, `@honocube/media/ui`,
`@honocube/metadata/ui`, `@honocube/import/ui` — never in `@honocube/app`,
and there are no separate `*-ui` packages. The API entry stays
server-only (no React); the `./ui` subpath is a separate import with
optional peers (`react`, `@honocube/core`, `@honocube/ui`,
`lucide-react`), so importing a plugin never pulls UI and importing its
screens is the explicit opt-in. Each `./ui` entry also ships a data
client (`createAuditClient`, `createWebhooksClient`, …) wired to the
plugin's real routes; screens stay controlled and take those functions
as callbacks. Jobs has no admin screen (a later add-on if needed), and
chart/gantt-type views are plugin territory (`@honocube/ui-extras`),
not core/app. Plugin field types (image/media, barcode/QR) render in
generic forms only when the host registers renderers
(`mediaFieldRenderers`, `scannerFieldRenderers`); unregistered types
fall back to a plain input preserving the stored value.

Third-party plugins use the same contract — see [Writing plugins](./writing-plugins.md). Plugins declare `apiVersion: 1`, their capabilities and route prefixes; composition rejects duplicates, collisions and version mismatches at startup.

---

## Versioning policy (hybrid)

- **Kernel family** — `@honocube/contracts`, `@honocube/api`, `@honocube/core`, `@honocube/ui`, `@honocube/app` (and `ui-extras`) share **one version train**. They are one typegraph; lockstep avoids a compatibility matrix.
- **Optional packages** — the plugin packages, domain packs, auth adapter and CLI version **independently** (changesets). Their compatibility contract is the peer range on `@honocube/api`/`@honocube/contracts` (`^2`).
- **Releases are human steps**: publish, tag and version bumps are never agent actions (`AGENTS.md`).

`@honocube/contracts` is the compatibility floor: if two packages agree on contracts major, they compose.

---

## The four consumer modes

Every plugin package's tests demonstrate all four (RFC 0002 §3.3) — pick per deployment:

1. **Memory store** — tests, demos, single-isolate.
2. **Declared schema + Drizzle store** — copy the per-dialect gist from the [feature-tables guide](./feature-tables.md) into your schema/migration (or declare it with `declareXTable()`), pass `{ db, table }` to the adapter. Honocube never creates the table.
3. **Bring-your-own table** — point the store adapter at your existing table and map renamed properties with `columns: { tenantId: "orgId" }` (legacy/strangler-fig migrations); differing storage shapes go through `transforms`.
4. **Custom port** — implement the store interface against anything (KV, Redis, an internal API).
