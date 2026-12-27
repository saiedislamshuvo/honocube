# Multi-Tenancy & Access Control (FLAC / RBAC)

Honocube's access model has three layers, all fail-closed:

1. **Tenancy** — which tenant's rows a request may touch. Configured
   once, globally, in `createApp({ tenancy })`; resources only override
   the column name or opt out for shared tables.
2. **RBAC** — which operations a caller may run: per-resource `roles`,
   `permissions` (evaluated through `auth.can`), or an `authorize`
   callback. A resource with no policy and no `public: true` denies
   every operation.
3. **FLAC** — which fields a caller may read/write: per-resource
   `fields` rules (`FieldRule`), enforced on responses, writes,
   aggregates, search, realtime, and system payloads (outbox/audit/
   webhook) alike.

There is no `tenant: { resolve }` or `flac: { hiddenFields }` resource
option — earlier drafts of this guide described those; they never
existed, and following them configured no isolation at all. The real
shapes are below, and the main snippet is executed by
`packages/api/tests/docs/quickstart.test.ts` with isolation assertions.

## The whole shape in one snippet

Identity here comes from demo headers so the snippet runs standalone.
**Never trust client-supplied identity headers in production** — in a
real app `getContext` reads your authenticated session/JWT (Better Auth
or any auth provider; Honocube ships no auth of its own) and the tenant
comes from the caller's verified membership, not from the request.

```typescript
// honocube-tenancy-guide
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { createApp, createDrizzleAdapter } from "@honocube/api";

const client = createClient({ url: ":memory:" });
const db = drizzle(client);

export const projects = sqliteTable("projects", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tenantId: text("tenant_id"),
  name: text("name").notNull(),
  budget: integer("budget"),
});
await client.execute(`
  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id TEXT,
    name TEXT NOT NULL,
    budget INTEGER
  )
`);

const app = createApp({
  adapter: createDrizzleAdapter(db, { dialect: "sqlite" }),
  runtime: "node-single",
  // Demo identity stand-in: replace with your session/JWT lookup.
  getContext: (c) => ({
    user: {
      id: c.req.header("x-user-id") ?? "anonymous",
      role: c.req.header("x-role") ?? "viewer",
      tenantId: c.req.header("x-tenant-id") ?? null,
      permissions: (c.req.header("x-permissions") ?? "")
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean),
    },
  }),
  auth: {
    // Permission strings from resource `permissions` land here.
    can: (ctx, permission) => ctx.user.permissions.includes(permission),
    getRole: (ctx) => ctx.user.role,
  },
  tenancy: {
    field: "tenantId", // tenant column on resource tables (default)
    resolve: (c, ctx) => ctx.user.tenantId,
    // Forwarded host/IP headers are ignored unless a proxy that
    // overwrites them sits in front of you. Default: false.
    trustProxy: false,
  },
});

const projectsResource = app.defineResource({
  name: "projects",
  table: projects,
  permissions: {
    list: "projects:read",
    detail: "projects:read",
    create: "projects:create",
    update: "projects:update",
    delete: "projects:delete",
  },
  fields: {
    // Only admin/finance may read budget; only admin may write it.
    budget: { read: ["admin", "finance"], write: ["admin"] },
  },
  // Write-denied fields are stripped by default; "reject" answers
  // 403 FIELD_FORBIDDEN instead.
  fieldViolationStrategy: "reject",
  validator: z.object({
    name: z.string().min(1),
    budget: z.number().optional(),
  }),
});

const api = app.defineApi(
  { projects: projectsResource },
  {
    docs: {
      // Docs are fail-closed too: authorize, or public: true (demo).
      authorize: (c, ctx) => ctx?.user?.role === "admin",
      path: "/docs",
      specPath: "/openapi.json",
    },
  }
);

export default api;
```

What that enforces (all asserted in the docs test):

- Create as tenant A stamps `tenantId` server-side. A payload naming
  a different tenant is refused with **403 `TENANT_ACCESS_DENIED`** —
  never silently restamped, never honoured.
- List/detail/aggregate/search as tenant B never see tenant A's rows;
  a cross-tenant detail answers **404**, not 403 (existence is not
  leaked). Updates and deletes are scoped the same way.
- No resolved tenant → **400 `TENANT_REQUIRED`** (tenancy enforcement
  is on by default; see `enforce`/`bypass` below).
- A caller without `projects:read` → **403**, tenant or not.
- `budget` is stripped from responses for roles other than
  admin/finance, and writing it as a non-admin → **403
  `FIELD_FORBIDDEN`** under `fieldViolationStrategy: "reject"`.

## Global tenancy (`createApp`)

```typescript
tenancy: {
  field: "tenantId",              // default tenant column name
  resolve: (c, ctx) => ctx.user.tenantId,  // string | number | array | null
  enforce: true,                  // default: unresolved tenant -> 400
  bypass: (c, ctx) => ctx.user.isSuperadmin, // explicit global view
  trustProxy: false,              // see below
  timezone: "Asia/Dhaka",         // naming-series date tokens; default UTC
  hierarchy: { /* parent/subsidiary resolution, master data */ },
  domains: domainManager,         // host-based routing via @honocube/domains
}
```

- `resolve` may return an **array** for holding-company callers who
  belong to several tenants; reads union those tenants. A write whose
  tenant is ambiguous must name it in the payload (validated against
  the caller's memberships) or it is refused with `TENANT_REQUIRED`.
- `bypass` is the only global-view escape hatch — make it a
  platform-admin check, never a request parameter.
- **Host-based tenancy** (`domains`): the host *selects* a tenant;
  the caller's authenticated membership still *authorizes* it. A
  mismatch answers 403, and with no membership evidence at all (the
  resolver returns nothing and the context carries no tenant claim)
  the host tenant is never adopted — that also answers 403
  (`TENANT_MEMBERSHIP_REQUIRED`). A genuinely public host-routed
  surface returns the host tenant from its own `resolve`; that
  resolver answer is the membership evidence. `x-forwarded-host` is honoured only with
  `trustProxy: true`, which you set only behind a proxy that
  overwrites forwarded headers — otherwise any client can present
  another tenant's host. The same flag gates forwarded IP headers
  used for rate-limit keys and audit IPs. Custom domains stay
  `pending` until DNS ownership is proven; registering an existing
  domain answers 409.

## Custom domains on Cloudflare or a VPS

One tenant UI/API, one host-adapter contract (`add`/`remove`/`verify`/
`status`); the developer picks the host. Honocube owns the tenant
mapping and approval, the host owns routing and SSL. Host selection
never authorizes: authenticated membership still decides (above).

**Cloudflare (Workers + D1 or anywhere).** Enable Cloudflare for SaaS
on your zone, set a fallback origin, then:

```typescript
import { createDomainsPlugin, createCloudflareDomainHost } from "@honocube/domains";

createDomainsPlugin({
  store, rootDomain: "honocube.app",
  hostAdapter: createCloudflareDomainHost({
    zoneId: env.CLOUDFLARE_ZONE_ID,
    apiToken: env.CLOUDFLARE_API_TOKEN,
    fallbackOrigin: "fallback.honocube.app",
  }),
  authorize,
});
```

Tenant adds `portal.acme.com` in the same domains UI; the adapter
creates the Cloudflare custom hostname, the tenant CNAMEs to the
fallback origin and adds the verification TXT records shown in the
API response, Cloudflare issues SSL, and `POST /domains/:id/verify`
(or `GET /domains/:id/status`) syncs the mapping to `active`.
Deleting the domain deletes the custom hostname first — if that
fails, the mapping is kept.

**VPS — any reverse proxy.** Use the generic adapter and enable the
secret-gated approval endpoint:

```typescript
import { createDomainsPlugin, createVpsDomainHost } from "@honocube/domains";

createDomainsPlugin({
  store, rootDomain: "honocube.app",
  hostAdapter: createVpsDomainHost({ target: "203.0.113.10", verifyDns }),
  hostCheckSecret: env.HOST_CHECK_SECRET,
  authorize,
});
```

`GET /domains/host-check?domain=portal.acme.com` with header
`x-host-check-secret: …` answers `200 { approved: true }` only for a
registered pending/active domain, `404` otherwise — a proxy never
mints certificates for arbitrary names, and no tenant identity leaks.

- **Caddy (on-demand TLS):** point `ask` at the check endpoint:
  `on_demand_tls { ask http://localhost:3000/domains/host-check?secret=… }`
  with a catch-all site block proxying to the app. Caddy passes the
  requested domain as the `domain` query parameter.
- **Nginx:** catch-all `server_name _;` proxying to the app, with
  `auth_request` to an internal location that forwards
  `/domains/host-check?domain=$host` plus the secret header before
  certbot/ACME issuance automation runs for that host.
- **Dokploy / Traefik:** add the customer domain and Let's Encrypt
  certificate in Dokploy (Traefik terminates TLS and routes by host);
  the Honocube mapping and host-check stay the tenant-approval record.

## Per-resource tenancy overrides

```typescript
// Different column name on this table:
tenancy: { field: "organizationId" }

// Shared/global table (countries, currencies catalog, …):
tenancy: { skip: true }

// Master data inherited from a parent tenant:
tenancy: { inheritFromParent: true }   // alias: masterData: true
```

`tenancy: false` also disables scoping for the resource. Relations to
tenanted tables are checked against the caller's tenant as well; a
relation target with no tenant column must be declared global
(`tenancy: false` on the relation) or it is treated as not visible.

## RBAC: roles, permissions, authorize

```typescript
roles: ["admin", "editor"],                    // all methods
roles: { list: ["viewer", "admin"], delete: ["admin"] }, // per method
permissions: { create: "projects:create" },    // via auth.can(ctx, perm, record?)
authorize: (ctx, action, record) => ctx.user.id === record?.ownerId,
```

- `auth.can(appContext, permission, record?)` is your permission
  engine hook — RBAC tables, Casbin, a static map, whatever you run.
  Honocube only asks the question.
- `auth.getRole(appContext)` feeds role lists (resource `roles`,
  workflow transition roles, and `fields` role rules). Without it,
  common context shapes (`ctx.role`, `ctx.user.role`, session member
  role) are read as a fallback.
- `authorize` runs per operation and, where a record exists, per
  record. Row-level denial answers 404 so existence doesn't leak.
- Custom `actions` follow the same policy (`public`, `roles`,
  `permission` on the action) — there is no unauthenticated side door.

## FLAC: `fields` rules

```typescript
fields: {
  salary: { read: ["hr", "admin"], write: ["hr"] },
  ssn: { read: false, mask: "***" },              // hidden, masked if surfaced
  internalNote: { read: "notes:internal" },       // permission via auth.can
  ownerEmail: { read: (ctx, record) => ctx.user.id === record.ownerId },
},
hidden: ["passwordHash"],  // stripped everywhere, no opt-in
```

Each `read`/`write` rule is `boolean` | role list | permission string
| predicate. Denied reads strip the field (or apply `mask`); denied
writes strip by default or reject with `fieldViolationStrategy:
"reject"`. Unknown rule shapes deny and **throw at startup** — a typo
must not silently open a field.

The same rules hold on every surface: list, detail, aggregate,
search (denied fields are not indexed/matched for that caller),
error bodies (no record payloads), realtime (events are **ids-only**;
subscribers refetch through detail policy), and system payloads —
outbox/webhook deliveries and audit diffs strip or mask restricted
fields by default. Opt specific fields back into system payloads with
`includeRestrictedFields: ["salary"]` only when the receiving system
is trusted with them. `hidden` fields can never be opted back in.

Kernel-managed fields are system-only on write, on every surface
(create, update, batch, import, restore, nested relations):
`hidden` fields, the soft-delete stamp, the `versionControl` field
and the configured timestamp fields are stripped from client
payloads — with or without a validator, and even if a hook or
validator transform reintroduces them. The one exception is the
version field on an update, which is the expected-version OCC
input: it is checked against the stored value and overwritten with
the next version, never written as supplied. A `version`/`createdAt`
column the kernel does not manage (no `versionControl`/`timestamps`
config) stays an ordinary business field.

## Plugin tenancy

Plugin packages (webhooks, audit, automation, notifications, email,
media, metadata, domains) isolate their objects by tenant the
same way: cross-tenant by-id access answers 404, an unresolved tenant
answers 403 — never an all-tenants fallback — and server-generated
ids cannot collide across tenants. Metadata field *definitions*
overlay: shared definitions (operator-level, behind the separate
default-deny `authorizeDefinitions` hook — a tenant admin cannot
redefine the shared shape) form the base every tenant sees, and a
tenant's own definitions shadow shared fields for that tenant only.
Metadata *values* are tenant-scoped and validate against the
writing tenant's effective definitions. Without tenancy
(`tenancy: { mode: "single" }` on the plugin) none of this exists:
definitions are just definitions.

Single-tenant deployments opt out explicitly, per plugin:

```typescript
createWebhookPlugin({ tenancy: { mode: "single" }, endpointStore, outboxStore, deliveryStore })
```

That maps every request to one bucket (and is the only mode where
legacy unstamped/global rows remain visible; in multi-tenant mode
they are orphaned — invisible, never deleted).

**Currency is the exception:** currencies, rates, and the base
currency are platform-global data, so the plugin requires the
acknowledgement up front and a platform-admin gate on writes:

```typescript
createCurrencyPlugin({
  scope: "global", // required — omitting it throws at startup
  store: currencyStore, // Drizzle stores (or an explicit manager)
  rateStore: exchangeRateStore,
  authorize: (c, ctx, { action }) =>
    action === "read" ? !!ctx?.user : !!ctx?.user?.isPlatformAdmin,
})
```

## Checklist

- [ ] Tenant resolved from authenticated membership, never from
      client input; `trustProxy` only behind a header-overwriting proxy.
- [ ] Every resource has `roles`/`permissions`/`authorize` (or a
      deliberate, reviewed `public: true`).
- [ ] Sensitive fields have `fields` rules or are `hidden`; startup
      validation passing means the shapes are real.
- [ ] Docs guarded with `docs.authorize`.
- [ ] Plugins in multi-tenant mode (default) or explicit
      `tenancy: { mode: "single" }`; currency gated as platform-global.
