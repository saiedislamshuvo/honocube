# @honocube/metadata

Per-resource metadata for HonoCube — typed field definitions plus
per-record values in the resource's own `<resource>_metadatas` table.
Port-first, opt-in per resource (`metadata: true`).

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
npm install @honocube/metadata
```

## Usage

```typescript
import { createMetadataPlugin } from "@honocube/metadata";
import {
  createDrizzleMetadataDefinitionStore,
  createDrizzleMetadataValueStore,
} from "@honocube/metadata/drizzle";
import {
  declareMetadataDefinitionTable,
  declareMetadataTable,
} from "@honocube/metadata/schema/postgres";

const app = createApp({
  adapter,
  plugins: [
    createMetadataPlugin({
      // Tenant-facing: definition reads, validation, values.
      authorize: (c, ctx) => !!ctx?.user?.isAdmin,
      // Operator-only: redefining the shared shape (default-deny
      // when omitted; seed in code instead).
      authorizeDefinitions: (c, ctx) => !!ctx?.user?.isOperator,
      // Explicit stores — no implicit in-memory default. The memory
      // stores are the explicit dev/test choice.
      definitions: createDrizzleMetadataDefinitionStore({
        db,
        table: declareMetadataDefinitionTable(),
      }),
      values: {
        purchase_orders: createDrizzleMetadataValueStore({
          db,
          table: declareMetadataTable("purchase_order_metadatas"),
          resource: "purchase_orders",
        }),
      },
    }),
  ],
});

// On the resource: metadata: true (assembly fails without the store).
```

## Table shape

Two developer-owned tables (copy the per-dialect gist from the
[feature-tables guide](https://honocube.com/docs/guides/feature-tables)
into your migration — Honocube never creates them):

- `metadata_definitions` — typed field definitions scoped by
  resource only, one per `(resource, name)`, shared by all tenants
  (no tenant column).
- `<resource>_metadatas` (you name it, e.g.
  `purchase_order_metadatas`) — one row per `(record, tenant)`
  holding a JSON `values` object. One JSON row per record, not EAV:
  values are read/written/validated as a whole and are **not core
  reporting data** — anything needing filtering, joins, or reporting
  belongs in a real column on the resource table. Per-resource tables
  migrate/drop with their resource, and the table itself is the
  resource scope.

## Notes

- Definitions are shared (same for all tenants) and operator-level:
  definition writes need the separate `authorizeDefinitions` hook
  and deny by default without it — `authorize` (tenant admin) and
  `public: true` never grant them. Values are tenant-scoped and
  fail closed. Value routes do not verify the record exists or
  apply per-record resource permissions; gate that in `authorize`
  (its context carries the path) if it matters.
  Single-tenant deployments opt in with `tenancy: { mode: "single" }`.
  Unstamped values rows use the `''` tenant sentinel so the unique
  index covers them.
- Routes: `/metadata/definitions*`, `/metadata/validate`,
  `/metadata/:resource/:recordId` (GET/PUT/PATCH/DELETE values).
  A `metadata` object in a `metadata: true` resource's
  create/update payload is validated **and persisted** through the
  explicit value store in the same transaction/driver batch as the
  record (create replaces, update merges, `null` removes) — no
  second call. The Drizzle store joins the transaction/batch;
  memory/custom stores defer to after-commit. `metadata: true` is
  authoritative both ways: a store for a composed resource without
  it fails assembly, as does enabling it without a store.
- Existing tables with different property names work via
  `columns: { recordId: "poId", tenantId: "orgId", values: "payload" }`.
- `seed` definitions register into the store at boot (same id
  re-registers), so code-defined definitions overwrite same-id rows
  on restart.
- This package replaces `@honocube/custom-fields` (clean break,
  pre-stable) — see the metadata guide's migration note.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
