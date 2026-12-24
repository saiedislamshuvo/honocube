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
import { createDomainsPlugin } from "@honocube/domains";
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
- The store port is trusted/operator-level (no tenant scope — host resolution needs the full registry); tenant enforcement lives in the manager and routes. Never expose a store to tenant code. The persistent manager resolves hosts from a hydrated snapshot: other instances' writes appear after `hydrate()`.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
