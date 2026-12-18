# @honocube/webhooks

Outbox, delivery pipeline and endpoint registry for HonoCube — port-first, opt-in.

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Pre-1.0: the API may
change between minor releases until 1.0.

Peer dependencies (your copy runs): `drizzle-orm` `>=0.45.0`.

## Install

```bash
npm install @honocube/webhooks
```

## Usage

```typescript
import { createWebhookPlugin } from "@honocube/webhooks";

const app = createApp({
  adapter,
  runtime: "node-single",
  plugins: [
    createWebhookPlugin({
      authorize: (c, ctx) => !!ctx?.user?.isAdmin,
      // endpointStore / outboxStore / deliveryStore: Drizzle stores
      // from "@honocube/webhooks/drizzle" for persistence.
    }),
  ],
});
```

## Notes

- Endpoints and deliveries are tenant-scoped; there are no global endpoints, and an unresolved tenant answers 403. Single-tenant deployments opt in with `tenancy: { mode: "single" }`.
- Dispatch goes through the shared outbound-URL guard (https-only, private/metadata addresses denied, signature headers not overridable, timeouts and response caps). Internal endpoints need the explicit `allowPrivateHosts` opt-in.
- Payloads are system-projected: hidden/FLAC-restricted fields are stripped unless the resource opts them in via `includeRestrictedFields`.
- Schema DDL: `honocube generate webhooks --dialect sqlite|postgres|mysql`, or the `declareOutboxTable` / `declareWebhookDeliveryTable` / `declareWebhookEndpointTable` factories.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
