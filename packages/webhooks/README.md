# @honocube/webhooks

Outbox, delivery pipeline and endpoint registry for HonoCube — port-first, opt-in.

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

## Background delivery with jobs (opt-in)

Pass a jobs client as `jobs` and delivery moves to the queue: after
commit the plugin enqueues one `webhooks.deliver` job per outbox
record (tenant stamped, idempotency key `webhooks.deliver:<outboxId>`)
instead of delivering inline, and the queue owns
retry/backoff/dead-lettering. `maxAttempts`/`retryBackoffMs` map onto
the job retry policy exactly (doubling, 1h cap). Register the handler
in your runner, sharing the plugin's stores/config:

```typescript
import { createJobs } from "@honocube/jobs";
import { createWebhookPlugin, createWebhookDeliveryJob } from "@honocube/webhooks";

const webhookDelivery = { endpointStore, deliveryStore, outboxStore };
const jobs = createJobs({
  adapter, // your QueueAdapter (Cloudflare Queues, memory, Redis…)
  jobs: [createWebhookDeliveryJob(webhookDelivery)],
});
const plugin = createWebhookPlugin({ ...webhookDelivery, jobs });
```

Match tenancy on both sides (single-tenant: `tenancy: { mode:
"single" }` on `createJobs` too). Without `jobs`, behaviour is
unchanged: inline delivery (`mode: "sync" | "async"`) plus the outbox
poll for retries. With `jobs` the queue is the single delivery path:
records are atomically claimed `pending` → `processing`
(`OutboxStore.claimPending`, required in jobs mode — custom stores
implement it as one conditional update) before enqueue, skipping
the enqueue when the claim loses, so the outbox poll never races
the queue and a record it already delivered is never resurrected;
the outbox row and delivery log are still written,
408/429/5xx and transport errors retry, other 4xx and blocked
outbound URLs dead-letter, and an enqueue failure never falls back
inline (it may have landed — that would double-deliver); the record
stays `processing` for `recoverStuckWebhookDeliveries` to re-enqueue
past its lease (its attempt reset is likewise conditional —
`OutboxStore.resetClaim` — so recovery never rewinds a record a
queue retry has since claimed). The
`/webhooks/test` ping stays inline. Delivery is at-least-once: a
retry re-delivers to every matching endpoint, so receivers should
dedupe on the outbox record id.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
