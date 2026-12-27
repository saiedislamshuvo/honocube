# Audit Trail & Webhook Outbox

HonoCube provides opt-in **field-level audit entries** and a **webhook outbox** through separately registered plugin packages. Audit storage and delivery behavior depend on the stores you provide.

:::warning Unreleased main
These docs describe the current `main` branch, which is **not yet
published**. npm `latest` for `@honocube/api` is **2.0.2**, and the
other `@honocube/*` packages and APIs described here are not yet on
npm — install commands will not fetch the code these pages describe
until the next release. To try `main`, clone the monorepo and use
the workspace packages; expect breaking changes before release.
:::

---

## Field-Level Audit Trail

The audit engine captures actor information, timestamps, IP addresses, and exact diffs whenever records are created, updated, or deleted.

Register an explicit persistence port through `plugins` (`createAuditPlugin`), rather than storing an audit table on a resource config. `audit` enables selected mutation events; the store owns persistence.

```typescript
import { createApp } from "@honocube/api";
import { createAuditPlugin } from "@honocube/audit";
import { createDrizzleAuditLogStore } from "@honocube/audit/drizzle";
import { declareAuditTable } from "@honocube/audit/schema/postgres";

const auditPlugin = createAuditPlugin({
  // A store is required — no implicit default. This is the durable
  // wiring; createMemoryAuditLogStore() is the explicit dev/test
  // choice. Copy the audit_logs gist from the feature-tables guide
  // into your migration (or declare the table as here).
  store: createDrizzleAuditLogStore({ db, table: declareAuditTable() }),
  authorize: (c, appContext) => appContext.user?.role === "admin",
});

export const app = createApp({
  adapter,
  plugins: [auditPlugin],
});

export const accountsResource = app.defineResource({
  name: "accounts",
  table: accountsTable,
  audit: {
    enabled: true,
    excludeFields: ["passwordHash", "apiKey"],
  },
});
```

### Audit diff structure

Changing `creditLimit` from `5000` to `10000` produces this field diff:

```json
[
  { "field": "creditLimit", "from": 5000, "to": 10000 }
]
```

The audit runner logs persistence errors server-side without failing the main request. A custom store can implement `AuditLogStore` and adapt an existing table; consumers are not forced into a framework schema. Guard the plugin's `/audit-logs` routes with `authorize` as part of your application authorization policy.

---

## Webhook Outbox

Record selected resource mutations and attempt signed webhook deliveries with configurable retry metadata. Delivery is not guaranteed: configure persistent stores and a worker to process pending retries for a production deployment.

Dispatch signed outbox events by registering `@honocube/webhooks` explicitly through `plugins`. Resource-level `outbox` selects what gets emitted; the package owns registry, delivery and retry storage. All three stores are required — there is no implicit in-memory default; copy the `webhook_outboxes` / `webhook_deliveries` / `webhook_endpoints` gists from the [feature-tables guide](./feature-tables.md) into your migration.

```typescript
import { createApp } from "@honocube/api";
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

const webhooksPlugin = createWebhookPlugin({
  endpointStore: createDrizzleWebhookEndpointStore({ db, table: declareWebhookEndpointTable() }),
  outboxStore: createDrizzleOutboxStore({ db, table: declareOutboxTable() }),
  deliveryStore: createDrizzleDeliveryStore({ db, table: declareWebhookDeliveryTable() }),
  authorize: (c, appContext) => appContext.user?.role === "admin",
  endpoints: [
    {
      url: "https://billing.example.com/webhooks/orders",
      id: "orders-create-update",
      secret: process.env.WEBHOOK_SECRET!,
      events: ["orders.create", "orders.update"],
      enabled: true,
      tenantId: "acme", // static endpoints are tenant-owned; no global endpoints
    },
  ],
  maxAttempts: 3,
  retryBackoffMs: 1000,
});

export const app = createApp({
  adapter,
  plugins: [webhooksPlugin],
});

export const ordersResource = app.defineResource({
  name: "orders",
  table: ordersTable,
  outbox: { enabled: true },
});
```

The plugin records the outbox event through its `outboxStore`, then attempts delivery. Delivery errors are logged without rolling back the resource mutation. Stores are explicit and required: the Drizzle stores above give durable delivery and restart recovery; the `createMemory*` stores are a deliberate dev/test choice and lose pending events on restart. A recorded pending event is not proof of delivery. Guard `/webhooks` routes with the plugin's `authorize` hook.

### Signature verification

Deliveries carry `X-Honocube-Signature` in `t=<timestamp>,v1=<hex-signature>` format. Verify the raw request body with the helper from `@honocube/contracts`:

```typescript
import { verifyWebhookSignature } from "@honocube/contracts";

const result = await verifyWebhookSignature(
  rawRequestBody,
  request.headers.get("x-honocube-signature"),
  process.env.WEBHOOK_SECRET!,
);

if (!result.valid) {
  return new Response("Invalid webhook signature", { status: 401 });
}
```

### Outbound destination policy (SSRF)

Webhook delivery, the `/webhooks/test` endpoint, endpoint registration and
automation `webhook_post` actions all pass through one operator-owned egress
policy. By default only `https:` destinations are allowed, and private,
reserved, loopback, link-local (including the `169.254.169.254` cloud
metadata address) and local/internal hostnames are refused — a blocked URL
is never fetched. Registrant-supplied headers cannot override
`X-Honocube-Signature`/`X-Honocube-Event`/`X-Honocube-Delivery`, `Host` or
`Content-Length`. Deliveries time out after 10s, redirects are re-validated
per hop, and the stored `responseBody` is a capped prefix (8 KiB), never the
full body.

Widen the policy only as the operator, never from tenant input:

```typescript
const webhooksPlugin = createWebhookPlugin({
  endpointStore, outboxStore, deliveryStore, // as above
  outbound: {
    // Strong mode: pin egress to hosts you control.
    allowedHosts: ["billing.example.com", "*.partner.example.net"],
    // Optional DNS-rebinding defence where the platform allows it:
    // resolveHost: async (host) => (await lookup(host, { all: true })).map(r => r.address),
    timeoutMs: 5_000,
    maxResponseBodyBytes: 4_096,
    // Development / trusted internal receivers only:
    // allowHttp: true,
    // allowPrivateHosts: true,
  },
});
```

Residual risk: without `resolveHost` the guard judges the literal hostname,
and even with it `fetch` re-resolves at connect time — on Cloudflare Workers
there is no DNS pinning to close that rebinding window. `allowedHosts` is
the strong mode. The same `outbound` option exists on
`createAutomationPlugin` / `createAutomationEngine` and
`createWebhookManager`.

### Background delivery with jobs (opt-in)

Pass a jobs client as `jobs` and delivery moves to the queue: after
commit the plugin enqueues one `webhooks.deliver` job per outbox
record (tenant stamped, idempotency key `webhooks.deliver:<outboxId>`)
instead of delivering inline, and the queue owns
retry/backoff/dead-lettering. `maxAttempts`/`retryBackoffMs` map onto
the job retry policy exactly (doubling, 1h cap, no jitter). Register
the handler in your runner, sharing the plugin's stores/config:

```typescript
import { createJobs } from "@honocube/jobs";
import { createWebhookPlugin, createWebhookDeliveryJob } from "@honocube/webhooks";

const webhookDelivery = { endpointStore, deliveryStore, outboxStore };
const jobs = createJobs({
  adapter, // your QueueAdapter (Cloudflare Queues, memory, Redis…)
  jobs: [createWebhookDeliveryJob(webhookDelivery)],
});
const webhooksPlugin = createWebhookPlugin({ ...webhookDelivery, jobs });
```

Match tenancy on both sides (single-tenant: `tenancy: { mode:
"single" }` on `createJobs` too). Without `jobs`, behaviour is
unchanged: inline delivery plus the outbox poll for retries. With
`jobs` the queue is the single delivery path: records are
atomically claimed `pending` → `processing` before enqueue
(skipping the enqueue when the claim loses) so the outbox poll
never races it; the
outbox row and delivery log are still written, 408/429/5xx and
transport errors retry, other 4xx and blocked outbound URLs
dead-letter, and an enqueue failure never falls back inline (it may
have landed); stuck `processing` records are re-enqueued by
`recoverStuckWebhookDeliveries`. The `/webhooks/test` ping stays
inline. See the
[background jobs guide](./jobs.md) for the full semantics, including
`email.send` for `@honocube/email`.

## Audit retention + export

Retention is explicit operator policy: `applyAuditRetention({ store,
scope, olderThanDays, archive })` archives expiring entries through
your callback first (throwing aborts), then deletes them tenant-scoped
(or operator-wide with `SYSTEM_TENANT_SCOPE`). Schedule it with
`createAuditRetentionJob` plus `defineSchedule`/`runSchedules` from
`@honocube/jobs` (Cloudflare Cron Trigger or VPS crontab; each slot
enqueues idempotently). `GET /audit-logs/export?format=csv|json`
exports tenant-scoped entries with field diffs preserved.

Automation rules support AND/OR `conditionGroups` alongside flat
conditions, and actions with `delayMs`/`runAt` run through background
jobs (`createAutomationActionJob`); without a jobs client a delayed
action fails honestly instead of running immediately.
