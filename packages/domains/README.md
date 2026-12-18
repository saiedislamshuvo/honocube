# @honocube/domains

Multi-tenant domain routing and honest DNS verification for HonoCube.

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Pre-1.0: the API may
change between minor releases until 1.0.

Peer dependencies (your copy runs): `drizzle-orm` `>=0.45.0`.

## Install

```bash
npm install @honocube/domains
```

## Usage

```typescript
import { createDomainsPlugin } from "@honocube/domains";

const app = createApp({
  adapter,
  runtime: "node-single",
  // Host-based routing: pass the domains manager as the tenancy port.
  // tenancy: { domains: domainManager, trustProxy: false },
  plugins: [
    createDomainsPlugin({
      authorize: (c, ctx) => !!ctx?.user?.isAdmin,
      // store: createDrizzleTenantDomainStore from
      // "@honocube/domains/drizzle" for persistence.
    }),
  ],
});
```

## Notes

- A domain belongs to exactly one tenant: registering an existing (normalized) domain answers 409, and the type (subdomain vs custom) is derived server-side — clients cannot force activation.
- Custom domains stay `pending` until DNS ownership is proven with the verification token, which is shown only to the owning tenant at creation.
- Host-based tenant selection still requires authenticated membership; `x-forwarded-host` is honoured only with `trustProxy: true` behind a header-overwriting proxy.
- Schema DDL: `honocube generate domains` (sqlite), or `declareTenantDomainTable`.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
