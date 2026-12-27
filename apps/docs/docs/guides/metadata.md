---
title: Metadata
---

# Metadata

`@honocube/metadata` gives a resource typed extra fields without
changing the resource's own table: a developer enables it per
resource, field definitions describe the shape, and each record's
values live in that resource's own `<resource>_metadatas` table.
Tenancy is opt-in: without it definitions are just definitions;
with it, shared definitions form the base shape and each tenant may
add or shadow fields for itself only (overlay). It is the one thing formerly called "custom fields" — see the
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
- **Tenancy is opt-in; definitions overlay when it is on.**
  Single-tenant deployments (`tenancy: { mode: "single" }`) see no
  tenant concepts at all: definitions are just definitions, one
  `authorize` gate, no tenant resolution. With tenancy enabled
  (the default), a definition is either **shared** (no `tenantId`,
  operator-managed base shape every tenant sees) or one tenant's
  **own** — and a tenant's *effective* definitions are the shared
  set overlaid with its own: a tenant definition shadows the shared
  one with the same `(resource, name)` (label, type, options,
  required, default) for that tenant only, shared fields with no
  shadow still apply, and value writes validate against the writing
  tenant's effective set. Values fail closed per tenant: an
  unresolved tenant is a 403 on the tenant-facing routes, another
  tenant's definitions and values read as absent (404). Writes
  split by owner and **both default to deny**: `authorize` (the
  tenant-admin surface) guards definition reads, validation,
  values, and writes to the caller's *own* tenant definitions,
  while `authorizeDefinitions` alone guards *shared* definition
  writes (`POST /metadata/definitions?shared=1`, update/delete of a
  shared definition) — absent that hook, shared writes answer 403
  no matter what `authorize` or `public: true` say, so a tenant
  admin can never redefine fields for other tenants. The operator
  needs no resolved tenant for shared writes and need not also pass
  `authorize`; the operator hook alone never grants own-tenant
  writes or values. The tenant always comes from request context,
  never the body — a body `tenantId` that disagrees is rejected,
  never honoured or stripped. Auth stays whatever you already run
  (Better Auth or any `AuthPort`).
- **Values are not core reporting data.** They are one JSON object
  per record, validated at write time. If a value needs filtering,
  joining, aggregating, or reporting, put it in a real column on the
  resource table instead.

## Enable it for a resource

Two tables per dialect: the definitions table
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
      // Tenant-facing: definition reads, own definition writes,
      // validation, values.
      authorize: (c, ctx) => !!ctx?.user?.isAdmin,
      // Operator-only: shared definition writes (?shared=1). Omit
      // it and shared writes deny (seed in code instead).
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

A definition is `{ id, tenantId?, resource, name, label, type,
options?, defaultValue?, placeholder?, description?, required?,
position? }` with `type` one of `text`, `number`, `date`,
`boolean`, `select`, `textarea`. `tenantId` exists only when
tenancy is enabled: absent = shared, present = that tenant's own.
Definitions are validated before storage: name must be an
identifier, `select` requires unique non-empty `options`, and a
`defaultValue` must satisfy its own type. Seed them in code with
`seed: [...]` (same id re-registers at boot; a seed `tenantId`
seeds that tenant's own definition — trusted code only), manage
them over the routes, or use the service directly. With tenancy
enabled every definition call takes an explicit scope —
`tenantScope(id)` for a tenant's overlay, `SYSTEM_TENANT_SCOPE`
for the shared set; a scope-less call throws loudly. In single
mode definition calls take no scope at all:

```ts
import { createMetadataService } from "@honocube/metadata";
import { SYSTEM_TENANT_SCOPE, tenantScope } from "@honocube/contracts";

const metadata = createMetadataService({ definitions, values });
// Shared definition (operator scope). A tenant's own definition
// takes tenantScope(tenantId) instead and shadows this one for
// that tenant only.
await metadata.defineField(SYSTEM_TENANT_SCOPE, {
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
Definition reads serve the caller's effective definitions (shared +
own overlay); value routes are tenant-scoped and validate against
the effective set. Definition writes split by owner: creating
without `?shared=1` creates the caller's *own* tenant definition
(tenant-facing gate), `?shared=1` creates a *shared* definition
(operator hook only, no tenant needed), and update/delete follow
the existing definition's owner — shared needs the operator hook,
own needs that tenant plus the tenant-facing gate, another
tenant's answers 404. Both gates default to deny; `public: true`
opens tenant-facing routes (own definition writes included) and
never shared writes. In single mode there is no split and no
tenant: plain definitions behind the one `authorize` gate (and
passing `authorizeDefinitions` there throws at construction —
there is no shared shape for it to guard).

| Route | What |
|---|---|
| `GET /metadata/definitions?resource=` | Effective definitions (shared + own) |
| `GET /metadata/definitions?shared=1` | Shared definitions (operator) |
| `POST /metadata/definitions` | Create own definition (422 on invalid) |
| `POST /metadata/definitions?shared=1` | Create shared definition (operator) |
| `GET /metadata/definitions/:id` | One visible definition (shared or own) |
| `PUT /metadata/definitions/:id` | Update (owner's gate decides) |
| `DELETE /metadata/definitions/:id` | Delete (owner's gate decides) |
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

## Custom objects (dynamic, opt-in)

Runtime-defined objects — a name, a label, typed fields — plus
records holding a JSON values object validated against those
fields. This is for shapes end users define at runtime (a CRM
workspace's custom objects); anything needing joins, reporting, or
workflow state should be a real resource in code instead. Records
are not core reporting data, same guardrail as metadata values.

Explicit opt-in: pass both stores and the routes mount; omit them
and `/metadata/objects*` is a plain 404 and no tables are needed.

```ts
import {
  createDrizzleCustomObjectStore,
  createDrizzleCustomRecordStore,
} from "@honocube/metadata/drizzle";
import {
  declareCustomObjectTable,
  declareCustomRecordTable,
} from "@honocube/metadata/schema/postgres";

createMetadataPlugin({
  authorize, authorizeDefinitions, definitions, values,
  customObjects: {
    objects: createDrizzleCustomObjectStore({
      db, table: declareCustomObjectTable(), // custom_objects
    }),
    records: createDrizzleCustomRecordStore({
      db, table: declareCustomRecordTable(), // custom_records
    }),
    // seed: [{ id, name, label, fields }] — shared unless tenantId set.
  },
});
```

Tenancy follows definitions exactly. Single mode
(`tenancy: { mode: "single" }`): objects are just objects behind
the one `authorize` gate, no tenant concepts, a body/seed
`tenantId` is rejected. With tenancy enabled: an object is shared
(operator-managed, `?shared=1` + `authorizeDefinitions`) or one
tenant's own (tenant-facing `authorize`), and a tenant's own
object shadows the shared object with the same `name` for that
tenant only — two workspaces can have different shapes for the
same object name. Both gates default to deny. Records are always
the writing tenant's own: a shared object never means shared
records, another tenant's record is a 404, and an unresolved
tenant is a 403.

Fields reuse the six metadata types (`text`, `number`, `date`,
`boolean`, `select`, `textarea`) and validators — required,
select options, defaults, unknown keys rejected. There is no
`relation` type yet. Object `name` is immutable (records address
it by name); fields may evolve — old records read with defaults
for added fields, writes validate against the current shape, and
a patch prunes keys whose field was removed. Deleting an object
is **blocked while records exist** (409 with the count; for a
shared object, any tenant's records block the operator) — delete
the records first; there is no cascade.

| Route | What |
|---|---|
| `GET /metadata/objects` | Effective objects (`?shared=1`: shared set, operator) |
| `POST /metadata/objects` | Create own object (`?shared=1`: shared, operator) |
| `GET /metadata/objects/:name` | Effective object by name |
| `PATCH /metadata/objects/:name` | Update the object you own |
| `DELETE /metadata/objects/:name` | Delete (blocked while records exist) |
| `GET /metadata/objects/:name/records` | List: `filter.<field>=`, `search=`, `sort=`, `order=`, `limit=`, `offset=` |
| `POST /metadata/objects/:name/records` | Create record (`{ values }`, optional `id`) |
| `GET /metadata/objects/:name/records/:id` | One record (defaults applied) |
| `PUT` / `PATCH .../records/:id` | Replace / merge values (`null` removes) |
| `DELETE .../records/:id` | Delete record |

Query scope is deliberately phase-1: equality filter per field
(coerced by field type, defaults included), case-insensitive text
search over text/textarea/select values, sort by one field (or
`id`/`createdAt`/`updatedAt`), offset pagination (`limit` 1–500).
Unknown filter/sort fields and unknown query parameters fail loud
(400) — never silently ignored. No joins, no group-by.

Trusted server code can skip HTTP with
`createCustomObjectService({ objects, records, tenancy })` — same
scope contract as the metadata service (no scope in single mode,
explicit scope in multi). Contracts (`CustomObjectDefinition`,
`CustomRecord`, `validateCustomObjectDefinition`,
`applyCustomRecordQuery`, `effectiveCustomObjects`) live in
`@honocube/contracts` so a headless client can derive a collection
config from an object definition; rendering stays app-side.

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
store (`name`, `required`, `tenantId`, ...). JSON fields shape by
the declared column (native
`jsonb`/`json`, JSON text otherwise); `defaultValue` is
JSON-encoded so its type round-trips. Unstamped values rows use
the `''` tenant sentinel so the unique index covers them.

## Clean break: tenant-scoped definitions

Pre-stable, development mode — there is no compatibility shim and
no migration path to maintain. The definitions table now carries
`tenant_id` (`NOT NULL DEFAULT ''`; `''` = shared, or plain when
tenancy is not enabled) with unique
`(tenant_id, resource, name)` and index `(tenant_id, resource)`.
**Use the fresh gist as-is** — recreate the definitions table from
the current gist and re-seed; no `ALTER` migration is needed or
provided, and a legacy definitions table without the column does
not keep working. Code changes are equally direct:

- Definition service/store calls take an explicit scope when
  tenancy is enabled (`tenantScope(id)` / `SYSTEM_TENANT_SCOPE`);
  in single mode they take no scope and definitions carry no
  `tenantId` (a seed/body `tenantId` there is rejected loudly).
- `POST /metadata/definitions` now creates the caller's own tenant
  definition; shared creation is `POST /metadata/definitions?shared=1`
  (operator hook). Update/delete follow the definition's owner.
- `authorizeDefinitions` guards shared writes only, and only with
  tenancy enabled; passing it in single mode throws.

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
