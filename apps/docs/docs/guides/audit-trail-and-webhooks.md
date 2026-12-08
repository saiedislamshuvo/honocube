# Audit Trail & Webhook Outbox

HonoCube provides opt-in **field-level audit entries** and a **webhook outbox** through separately registered feature packages. Audit storage and delivery behavior depend on the stores you provide.

---

## Field-Level Audit Trail

The audit engine captures actor information, timestamps, IP addresses, and exact diffs whenever records are created, updated, or deleted.

Register an explicit persistence port through `features` (`createAuditFeature`), rather than storing an audit table on a resource config. `audit` enables selected mutation events; the store owns persistence.

```typescript
import { createApp } from "@honocube/api";
import { createAuditFeature, createMemoryAuditLogStore } from "@honocube/audit";

const auditFeature = createAuditFeature({
  store: createMemoryAuditLogStore(), // For development; choose a persistent store for production.
  authorize: (c, appContext) => appContext.user?.role === "admin",
});

export const app = createApp({
  adapter,
  features: [auditFeature],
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

The audit runner logs persistence errors server-side without failing the main request. A custom store can implement `AuditLogStore` and adapt an existing table; consumers are not forced into a framework schema. Guard the feature's `/audit-logs` routes with `authorize` as part of your application authorization policy.

---

## Webhook Outbox

Record selected resource mutations and attempt signed webhook deliveries with configurable retry metadata. Delivery is not guaranteed: configure persistent stores and a worker to process pending retries for a production deployment.

Dispatch signed outbox events by registering `@honocube/webhooks` explicitly through `features`. Resource-level `outbox` selects what gets emitted; the package owns registry, delivery and retry storage.

```typescript
import { createApp } from "@honocube/api";
import { createWebhookFeature } from "@honocube/webhooks";

const webhooksFeature = createWebhookFeature({
  endpoints: [
    {
      url: "https://billing.example.com/webhooks/orders",
      id: "orders-create-update",
      secret: process.env.WEBHOOK_SECRET!,
      events: ["orders.create", "orders.update"],
      enabled: true,
    },
  ],
  maxAttempts: 3,
  retryBackoffMs: 1000,
});

export const app = createApp({
  adapter,
  features: [webhooksFeature],
});

export const ordersResource = app.defineResource({
  name: "orders",
  table: ordersTable,
  outbox: { enabled: true },
});
```

The feature records the outbox event through its `outboxStore`, then attempts delivery. Delivery errors are logged without rolling back the resource mutation. The default stores are memory-backed; persistent `outboxStore`, `deliveryStore` and `endpointStore` implementations are needed for durable delivery and restart recovery. A recorded pending event is not proof of delivery. Guard `/webhooks` routes with the feature's `authorize` hook.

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
