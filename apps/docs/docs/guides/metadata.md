---
title: Metadata
---

# Metadata

`@honocube/metadata` gives a resource typed extra fields without
changing the resource's own table: a developer enables it per
resource, shared field definitions describe the shape (the same for
all tenants), and each record's tenant-scoped values live in that
resource's own `<resource>_metadatas` table. It is the one thing formerly called "custom fields" — see the
[migration note](#migration-from-custom-fields).

:::warning Unreleased main
These docs describe the current `main` branch, which is **not yet
published**. npm `latest` for `@honocube/api` is **2.0.2**, and the
other `@honocube/*` packages and APIs described here are not yet on
npm — install commands will not fetch the code these pages describe
until the next release. To try `main`, clone the monorepo and use
the workspace packages; expect breaking changes before release.
:::

Rules that shape the design:

- **Opt-in per resource.** `metadata: true` on the resource config,
  default off, and authoritative in both directions. Enabling it
  without the plugin — or without an explicit value store for that
  resource — fails app assembly loudly, and so does registering a
  value store for a composed resource that did not opt in. There is
  no implicit in-memory store.
- **The developer owns the tables.** Copy the per-dialect gist from
  the [feature-tables guide](./feature-tables.md) into your schema
  and run your migration. Honocube never creates a table (no runtime
  DDL).
- **Definitions are shared; values are tenant-scoped.**
  Definitions are registered in code or via routes, the same for
  all tenants — there is no per-tenant definition and no tenant
  column on `metadata_definitions`. Values fail closed per tenant:
  an unresolved tenant is a 403 on the tenant-facing routes,
  another tenant's values read as absent. Because definition
  writes change the shape for everyone, they are operator-level
  and split from tenant authorization: `authorize` guards
  definition reads, validation, and values (the tenant-admin
  surface), while `authorizeDefinitions` alone guards definition
  create/update/delete and **defaults to deny** — absent the hook,
  definition writes answer 403 no matter what `authorize` or
  `public: true` say, so a tenant admin can never redefine fields
  for other tenants. The operator hook needs no resolved tenant
  (definitions carry none) and need not also pass `authorize`.
  Auth stays whatever you already run (Better Auth or any
  `AuthPort`).
- **Values are not core reporting data.** They are one JSON object
  per record, validated at write time. If a value needs filtering,
  joining, aggregating, or reporting, put it in a real column on the
  resource table instead.

## Enable it for a resource

Two tables per dialect: the shared definitions table
(`metadata_definitions`) and one values table per enabled resource,
named by you after the resource — `purchase_order_metadatas` for a
`purchase_orders` resource (plural `metadatas`). The shipped
`schema/<dialect>.sql` and the feature-tables gists show both; rename
the example values table in your copy.

```ts
import { createApp } from "@honocube/api";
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
      // Operator-only: redefining the shared shape. Omit it and
      // definition writes deny (seed in code instead).
      authorizeDefinitions: (c, ctx) => !!ctx?.user?.isOperator,
      // Explicit stores — no implicit in-memory default. The memory
      // stores (createMemoryMetadataDefinitionStore /
      // createMemoryMetadataValueStore) are the dev/test choice.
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

const purchaseOrders = app.defineResource({
  name: "purchase_orders",
  table: purchaseOrdersTable,
  metadata: true, // assembly fails if the value store above is missing
  validator: purchaseOrderValidator,
});
```

SQLite/D1 and MySQL are the same wiring with
`@honocube/metadata/schema/sqlite` or `.../schema/mysql` and the
matching gist SQL. MySQL support is SQL-generation verified in this
repo (labelled simulated in tests — no live MySQL harness); SQLite is
live-tested, PostgreSQL/D1 run where their scratch drivers are
installed.

## Definitions

A definition is `{ id, resource, name, label, type, options?,
defaultValue?, placeholder?, description?, required?, position? }`
(no `tenantId` — definitions are shared) with `type` one of
`text`, `number`, `date`, `boolean`,
`select`, `textarea`. Definitions are validated before storage: name
must be an identifier, `select` requires unique non-empty `options`,
and a `defaultValue` must satisfy its own type. Seed them in code
with `seed: [...]` (same id re-registers at boot), manage them over
the routes, or use the service directly:

```ts
import { createMetadataService } from "@honocube/metadata";
import { tenantScope } from "@honocube/contracts";

const metadata = createMetadataService({ definitions, values });
// Definitions take no tenant scope — they are shared.
await metadata.defineField({
  id: "warranty-months",
  resource: "purchase_orders",
  name: "warrantyMonths",
  label: "Warranty Months",
  type: "number",
  required: true,
});
await metadata.setValues(tenantScope(tenantId), "purchase_orders", orderId, {
  warrantyMonths: 24,
});
const { values } = await metadata.getValues(
  tenantScope(tenantId),
  "purchase_orders",
  orderId
);
```

## Routes

Tenant-facing routes run the plugin `authorize` hook (fail-closed:
no hook and no explicit `public: true` means 403) and resolve the
tenant from request context — never from the body or query.
Definition reads serve the shared definitions to every resolved
tenant; value routes are tenant-scoped. Definition writes
(`POST/PUT/DELETE /metadata/definitions*`) run only
`authorizeDefinitions` instead — default-deny when the hook is
absent, unaffected by `authorize`/`public`, and with no tenant to
resolve.

| Route | What |
|---|---|
| `GET /metadata/definitions?resource=` | List definitions |
| `POST /metadata/definitions` | Create a definition (422 on invalid) |
| `GET /metadata/definitions/:id` | One shared definition |
| `PUT /metadata/definitions/:id` | Update a definition |
| `DELETE /metadata/definitions/:id` | Delete a definition |
| `POST /metadata/validate` | Preview `{ resource, values }` validation |
| `GET /metadata/:resource/:recordId` | Effective values (stored over defaults) |
| `PUT /metadata/:resource/:recordId` | Replace values (`{ values }`, validated whole) |
| `PATCH /metadata/:resource/:recordId` | Merge values (`null` removes a key) |
| `DELETE /metadata/:resource/:recordId` | Delete the values row |

A resource with no registered value store answers 404
`METADATA_NOT_ENABLED`; invalid values answer 422
`METADATA_VALIDATION` with per-field `errors`. Metadata is served
only through these routes/service — it is never projected into
resource list/detail responses. For a composed resource, value
routes also apply the record's own permissions through the kernel
record-authorization seam, fail-closed: reading values needs the
record's `detail` permission, writing/deleting values needs its
`update` permission — the same permission as editing the record.
Record-independent denial answers 403 (identical for missing ids);
a missing, out-of-scope, or row-denied record answers 404. The
plugin `authorize` hook is an additional gate, never a substitute.
(Routes/service-only mounting, where the resource is not composed
in this app, has no record to check against; `authorize`/`public`
is the only gate there.)

## Payload metadata: validated and persisted on write

On a `metadata: true` resource, a `metadata` object in a
create/update payload is validated against the definitions through
the kernel write seam and **persisted through the resource's
explicit value store in the same write** — no second call. Required
fields bite on create (even with no `metadata` object), supplied
keys are checked on update, unknown keys are rejected. Create
replaces the record's values; update merges the supplied keys over
the stored values (`null` removes a key), so a metadata-only PATCH
works. Batch-create, batch-update, and import rows behave the same
per record.

Atomicity follows the write: with the Drizzle value store, payload
metadata runs inside the mutation transaction or enlists its upsert
in the driver batch, so it commits or rolls back with the record
(a generated-id create on D1 needs a client-generated id, exactly
like nested creates; otherwise it refuses loudly before writing).
Memory/custom stores cannot join a transaction or batch, so the
plugin defers them to after-commit — a failed write leaves no
orphan values, but atomicity requires a tx/enlist-capable store.
`metadata: true` is authoritative in both directions: enabling it
without the plugin or without that resource's value store fails
assembly, and a value store registered for a composed resource
without `metadata: true` fails assembly too. The routes/service
remain for explicit reads and writes outside resource payloads.

## Table shape: why one JSON row per record

The values table is `id`, `record_id`, `tenant_id`, `values` (JSON),
`created_at`, `updated_at`, unique on `(record_id, tenant_id)`. One
row per record with a JSON values object — not EAV (one row per
field) — because metadata values are read and written as a whole,
validated as a whole against the definitions, and explicitly not
core reporting data: EAV would buy per-field querying that metadata
must not promise, at the cost of joins and per-type value columns on
every read. The table is per-resource (not one shared values table)
so each resource's metadata can be migrated, indexed, backed up, or
dropped with the resource, and a value store can never read another
resource's rows — the table is the resource scope. `record_id` is
text so numeric and UUID record ids both work.

## Existing tables and column mapping

Already have tables with different property names? Map canonical
fields onto your table instead of implementing the port:

```ts
const values = createDrizzleMetadataValueStore({
  db,
  table: poMeta, // your table: poId, orgId, payload, ...
  resource: "purchase_orders",
  columns: { recordId: "poId", tenantId: "orgId", values: "payload" },
});
```

The same `columns`/`transforms` mapping works on the definition
store (`name`, `required`, ... — no `tenantId`; definitions are
shared). JSON fields shape by the declared column (native
`jsonb`/`json`, JSON text otherwise); `defaultValue` is
JSON-encoded so its type round-trips. Unstamped values rows use
the `''` tenant sentinel so the unique index covers them.

## Migration: per-tenant definitions → shared definitions

Earlier unreleased builds scoped definitions by tenant
(`tenant_id` on `metadata_definitions`, unique on
`(resource, name, tenant_id)`). Definitions are now shared, so
migrate before upgrading:

1. **Dedupe.** If several tenants defined the same
   `(resource, name)`, pick the canonical row (label, type, options,
   required, default) and delete the others. Values stored under a
   definition you drop keep their JSON keys; reads only surface
   defined fields, and the next write validates against the shared
   shape.
2. **Replace the indexes and drop the column.** The gist now has
   `metadata_definitions_resource_idx` on `(resource)` and unique
   `metadata_definitions_resource_name_unique` on `(resource, name)`,
   and no `tenant_id` column. For example (SQLite/PostgreSQL;
   adapt names to yours):

   ```sql
   DROP INDEX metadata_definitions_resource_name_tenant_unique;
   DROP INDEX metadata_definitions_resource_tenant_idx;
   CREATE UNIQUE INDEX metadata_definitions_resource_name_unique
     ON metadata_definitions (resource, name);
   CREATE INDEX metadata_definitions_resource_idx
     ON metadata_definitions (resource);
   ALTER TABLE metadata_definitions DROP COLUMN tenant_id;
   ```

   MySQL (simulated/SQL-generation in this repo — verify against
   your server): `ALTER TABLE metadata_definitions DROP INDEX
   metadata_definitions_resource_name_tenant_unique, DROP INDEX
   metadata_definitions_resource_tenant_idx, ADD UNIQUE INDEX
   metadata_definitions_resource_name_unique (resource, name), ADD
   INDEX metadata_definitions_resource_idx (resource), DROP COLUMN
   tenant_id;`
3. **Code.** Remove `tenantId` from seed/route definition bodies
   (it is ignored if still sent) and drop the tenant-scope argument
   from definition service/store calls:
   `defineField(def)`, `listDefinitions(resource?)`,
   `getDefinition(id)`, `updateDefinition(id, updates)`,
   `deleteDefinition(id)`, `validate(resource, values)`. Value calls
   keep their explicit tenant scope unchanged. A legacy definitions
   table that still has a defaulted `tenant_id` column keeps working
   unmapped until you run step 2 — but per-tenant duplicate rows
   would both apply, so dedupe first.

## Migration from custom-fields

Clean break, pre-stable — there is no compatibility shim:

- Package `@honocube/custom-fields` → `@honocube/metadata`;
  `createCustomFieldsPlugin` → `createMetadataPlugin` with
  `definitions` + per-resource `values` stores instead of one
  `store`; seed via `seed:` instead of `definitions:`.
- Contracts: `CustomFieldDefinition` → `MetadataFieldDefinition`
  with `collection` renamed to `resource`; `validateCustomFields` →
  `validateMetadataValues` (plus `validateMetadataDefinition`);
  the sync `CustomFieldsStore` type is gone — stores live in
  `@honocube/metadata`.
- Tables: `custom_fields` → `metadata_definitions` (`collection`
  column → `resource`), plus a new per-resource
  `<resource>_metadatas` values table — values previously had no
  table of their own. Copy the new gists and migrate; definitions
  rows carry over with the column rename.
- Routes: `/custom-fields*` → `/metadata/definitions*` and
  `/metadata/:resource/:recordId`; core/app helpers renamed
  (`injectMetadataIntoCollection`, `extractMetadata`,
  `mergeMetadataWithRecord`, nested values under `record.metadata`).
