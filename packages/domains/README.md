# @honocube/domains

Multi-tenant domain routing and honest DNS verification for HonoCube.

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Pre-1.0: the API may
change between minor releases until 1.0.

Peer dependencies (your copy runs): `drizzle-orm` `>=0.45.0`.

> **Not yet published:** this package is part of unreleased
> `main`. The install command below will not fetch this code until
> the next release (npm `latest` for `@honocube/api` is **2.0.2**).
> Clone the monorepo and use the workspace package meanwhile.

## Install

```bash
npm install @honocube/domains
```

## Usage

```typescript
import { createDomainsPlugin, createCloudflareDomainHost, createVpsDomainHost } from "@honocube/domains";
import { createDrizzleTenantDomainStore } from "@honocube/domains/drizzle";
import { declareTenantDomainTable } from "@honocube/domains/schema/postgres";

const app = createApp({
  adapter,
  // Host-based routing: pass the domains manager as the tenancy port.
  // tenancy: { domains: domainManager, trustProxy: false },
  plugins: [
    createDomainsPlugin({
      // A store (or manager) is required — no implicit default.
      // createDomainManager() via `manager` is the explicit
      // in-memory dev/test choice.
      store: createDrizzleTenantDomainStore({ db, table: declareTenantDomainTable() }),
      rootDomain: "honocube.app",
      // Host provisioning: pick ONE adapter (same tenant UI/API either way).
      // Cloudflare for SaaS (Workers + D1 or anywhere):
      hostAdapter: createCloudflareDomainHost({
        zoneId: env.CLOUDFLARE_ZONE_ID,
        apiToken: env.CLOUDFLARE_API_TOKEN, // secret storage, never a mapping
        fallbackOrigin: "fallback.honocube.app",
      }),
      // …or a generic VPS reverse proxy (Nginx / Dokploy-Traefik / Caddy):
      // hostAdapter: createVpsDomainHost({ target: "203.0.113.10", verifyDns }),
      // hostCheckSecret: env.HOST_CHECK_SECRET, // proxy approval endpoint
      authorize: (c, ctx) => !!ctx?.user?.isAdmin,
    }),
  ],
});
```

## Notes

- A domain belongs to exactly one tenant: registering an existing (normalized) domain answers 409, and the type (subdomain vs custom) is derived server-side — clients cannot force activation.
- Custom domains stay `pending` until DNS ownership is proven with the verification token, which is shown only to the owning tenant at creation.
- Host-based tenant selection still requires authenticated membership; `x-forwarded-host` is honoured only with `trustProxy: true` behind a header-overwriting proxy.
- Table: copy the per-dialect gist (Drizzle definition + SQL, side by side) from the [feature-tables guide](https://honocube.com/docs/guides/feature-tables) into your schema/migration — Honocube never creates it. The `declareTenantDomainTable` factory from `@honocube/domains/schema/<dialect>` declares the same table in code; an existing table with different property names works via `columns: { tenantId: "orgId" }`. The unique index on the normalized `domain` is the race-safe conflict backstop — dedupe existing rows before adding it.
- Host adapters implement one contract (`add`/`remove`/`verify`/`status`): custom-domain routes run through the configured adapter, subdomains skip it, and the result (`hostProvider`/`hostId`/`hostStatus`, DNS instructions, SSL status) is mirrored onto the mapping. A failed host removal keeps the mapping; a failed add keeps the registration with the error visible for retry.
- Cloudflare: enable Cloudflare for SaaS on your zone; the adapter calls the Custom Hostnames API (create/find/delete, status sync) and Cloudflare handles DNS validation + SSL. Customer CNAMEs to your fallback origin.
- VPS: any catch-all reverse proxy works. `GET /domains/host-check?domain=…` (secret via `x-host-check-secret` header or `secret` query, enabled only with `hostCheckSecret`) answers `{ approved }` for registered pending/active domains only — wire it as Caddy's on-demand TLS `ask` endpoint or Nginx `auth_request`; Dokploy/Traefik users add the domain + Let's Encrypt in Dokploy and use the same mapping/check. Honocube owns tenant mapping/approval; the proxy owns routing/SSL. Full recipes: multi-tenancy guide.
- Existing `tenant_domains` tables: add nullable `host_provider`, `host_id`, `host_status` columns (in the regenerated gist) to persist host state; tables without them keep working, host fields just do not persist.
- The store port is trusted/operator-level (no tenant scope — host resolution needs the full registry); tenant enforcement lives in the manager and routes. Never expose a store to tenant code. The persistent manager resolves hosts from a hydrated snapshot: other instances' writes appear after `hydrate()`.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
