# Resources

Resources are the heart of Honocube. A Resource represents a single entity in your system and maps directly to a database table.

## Defining a Resource

Use the `defineResource` function (returned from `createApp`) to create a resource.

```typescript
import { z } from "zod";
import { usersTable } from "../db/schema";
import { defineResource } from "../honocube";

export const usersResource = defineResource({
  name: "users",
  table: usersTable,
  validator: z.object({
    email: z.string().email(),
    name: z.string().min(2),
  }),
  methods: ["list", "detail", "create", "update"], // Optional; defaults to list/detail/create/update/delete
});
```

## Configuration Options

| Option | Type | Description |
| :--- | :--- | :--- |
| `name` | `string` | The unique name for the resource (used in URLs). |
| `table` | `AnyTable` | The Drizzle table object. |
| `validator` | `StandardSchema \| { create: StandardSchema, update: StandardSchema }` | Schema(s) for validating incoming data. Any [Standard Schema](https://standardschema.dev) validator works — Zod, Valibot, ArkType. |
| `methods` | `ResourceMethodName[]` | Which operations to enable. Default: `list/detail/create/update/delete`. Opt-in: `batch-update`, `batch-delete`, `toggle`, `batch-toggle`, `aggregate`, `import-preview`, `import-execute`, `import-template`. Nothing mounts from config presence alone; unknown names throw. |
| `middleware` | `MiddlewareHandler[]` | Hono middleware specific to this resource. |
| `permissions` | `Record<string, string>` | Declarative permission strings for each action. |
| `softDelete` | `string` | The column name used for soft deletion. |
| `timestamps` | `boolean \| { createdAt: string, updatedAt: string }` | Enable automatic timestamp management. |
| `pagination` | `ResourcePaginationConfig` | Cursor / offset pagination settings (`type`, `defaultLimit`, `maxLimit`). |
| `aggregate` | `ResourceAggregateConfig` | Analytics settings for `GET /aggregate`. Mounting requires `"aggregate"` in `methods`; this config alone mounts nothing, and `{ enabled: false }` disables it. |
| `idempotency` | `IdempotencyConfig` | Safe mutation retries with `Idempotency-Key` and payload fingerprinting. |
| `rateLimit` | `ResourceRateLimitConfig` | Sliding window rate limiting with standard RFC headers. |
| `workflow` | `ResourceWorkflowConfig` | State machine transitions, role gating, and locked document enforcement. |
| `audit` | `ResourceAuditConfig` | Field-level before/after diff tracking and audit sink logging. |
| `webhooks` | `ResourceWebhooksConfig` | Transactional outbox event dispatching with HMAC-SHA256 signatures. |
| `tenant` | `ResourceTenantConfig` | Multi-tenant isolation and scoping. |
| `flac` | `ResourceFlacConfig` | Field-Level Access Control for hidden or read-only fields. |
| `computed` | `Record<string, Function>` | Virtual fields computed at query time. |
| `namingSeries` | `ResourceNamingSeriesConfig` | Auto-generated sequential business identifiers (e.g. `INV-2026-#####`). |

## Automatic CRUD Endpoints

When you define a resource, Honocube automatically generates the following Hono routes:

- `GET /` - List all records (with pagination, search, and filter).
- `GET /:id` - Get a single record.
- `POST /` - Create a new record.
- `PATCH /:id` - Update an existing record.
- `DELETE /:id` - Delete a record (or soft-delete if configured).
- `PUT /:id` - Documented alias of `PATCH /:id` (partial update), registered in the method registry until its removal.

All other operations are explicit opt-ins via `methods` — batch, toggle, aggregate, and import routes never mount by default or from config presence alone.

## Custom Validators

You can provide different validators for creation and updates:

```typescript
validator: {
  create: z.object({
    email: z.string().email(),
    password: z.string().min(8),
  }),
  update: z.object({
    name: z.string().optional(),
  }),
}
```

## Hooks

Hooks allow you to inject logic at various stages of the request lifecycle:

- `beforeFetch` / `afterFetch`
- `beforeCreate` / `afterCreate`
- `beforeUpdate` / `afterUpdate`
- `beforeDelete` / `afterDelete`

```typescript
hooks: {
  beforeCreate: async (data, c, tx, context) => {
    data.password = await hash(data.password);
    return data;
  },
}
```

Next, learn how to handle [Relationships](./relationships.md).
