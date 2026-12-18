# @honocube/email

Transactional email templates and rendering for HonoCube — port-first.

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Pre-1.0: the API may
change between minor releases until 1.0.

Peer dependencies (your copy runs): `drizzle-orm` `>=0.45.0`.

## Install

```bash
npm install @honocube/email
```

## Usage

```typescript
import { createEmailPlugin } from "@honocube/email";

const app = createApp({
  adapter,
  runtime: "node-single",
  plugins: [
    createEmailPlugin({
      authorize: (c, ctx) => !!ctx?.user?.isAdmin,
      // store: createDrizzleEmailTemplateStore from "@honocube/email/drizzle"
      // sender: your EmailPort adapter (Resend/SES/…) for the send route.
    }),
  ],
});
```

## Notes

- Templates are tenant-scoped; single-tenant deployments opt in with `tenancy: { mode: "single" }`.
- Sending is a port — no vendor SDK is bundled; without a `sender` the send route is unavailable rather than simulated.
- Schema DDL: `honocube generate email` (sqlite), or `declareEmailTemplateTable`.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
