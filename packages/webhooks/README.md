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
import {
  createDrizzleOutboxStore,
  createDrizzleDeliveryStore,
  createDrizzleWebhookEndpointStore,
} from "@honocube/webhooks/drizzle";
import {
  declareOutboxTable,
  declareWebhookDeliveryTable,
  declareWebhookEndpointTable,
} from "@honocube/webhooks/schema/postgres";

const app = createApp({
  adapter,
  plugins: [
    createWebhookPlugin({
      authorize: (c, ctx) => !!ctx?.user?.isAdmin,
      // All three stores are required — no implicit in-memory
      // default. The createMemory* stores are an explicit dev/test
      // choice; these Drizzle stores are the durable wiring.
      endpointStore: createDrizzleWebhookEndpointStore({ db, table: declareWebhookEndpointTable() }),
      outboxStore: createDrizzleOutboxStore({ db, table: declareOutboxTable() }),
      deliveryStore: createDrizzleDeliveryStore({ db, table: declareWebhookDeliveryTable() }),
    }),
  ],
});
```

## Notes

- Endpoints and deliveries are tenant-scoped; there are no global endpoints, and an unresolved tenant answers 403. Single-tenant deployments opt in with `tenancy: { mode: "single" }`.
- Dispatch goes through the shared outbound-URL guard (https-only, private/metadata addresses denied, signature headers not overridable, timeouts and response caps). Internal endpoints need the explicit `allowPrivateHosts` opt-in.
- Payloads are system-projected: hidden/FLAC-restricted fields are stripped unless the resource opts them in via `includeRestrictedFields`.
- Tables: copy the per-dialect gists (Drizzle definitions + SQL, side by side) from the [feature-tables guide](https://honocube.com/docs/guides/feature-tables) into your schema/migration — Honocube never creates them. The `declareOutboxTable` / `declareWebhookDeliveryTable` / `declareWebhookEndpointTable` factories from `@honocube/webhooks/schema/<dialect>` declare the same tables in code; existing tables with different property names work via `columns: { tenantId: "orgId" }`. Check your tables if you ran older shipped pg/mysql SQL: it was sqlite-derived (`attempt BOOLEAN` on PostgreSQL, `TEXT PRIMARY KEY` on MySQL) and does not match the factories.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
