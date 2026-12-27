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
      // Tenant-facing: definition reads, own definition writes,
      // validation, values.
      authorize: (c, ctx) => !!ctx?.user?.isAdmin,
      // Operator-only: shared definition writes (?shared=1;
      // default-deny when omitted; seed in code instead).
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

- `metadata_definitions` — typed field definitions, one per
  `(tenant, resource, name)`. `tenant_id ''` is a shared definition
  (or a plain definition when tenancy is not enabled); a tenant id
  is that tenant's own, shadowing the shared field for that tenant
  only.
- `<resource>_metadatas` (you name it, e.g.
  `purchase_order_metadatas`) — one row per `(record, tenant)`
  holding a JSON `values` object. One JSON row per record, not EAV:
  values are read/written/validated as a whole and are **not core
  reporting data** — anything needing filtering, joins, or reporting
  belongs in a real column on the resource table. Per-resource tables
  migrate/drop with their resource, and the table itself is the
  resource scope.

## Notes

- Tenancy is opt-in. Single mode (`tenancy: { mode: "single" }`):
  definitions are just definitions behind the one `authorize`
  gate, no tenant concepts. With tenancy enabled, definitions are
  shared + per-tenant overlay (a tenant's own definition shadows
  the shared `(resource, name)` for that tenant only; writes
  validate against the tenant's effective set). Own definition
  writes run the tenant-facing `authorize` gate; shared writes
  (`?shared=1`) need the separate operator `authorizeDefinitions`
  hook — both default to deny, and `authorize`/`public: true`
  never grant shared writes. Values are tenant-scoped and fail
  closed. Value routes do not verify the record exists or
  apply per-record resource permissions; gate that in `authorize`
  (its context carries the path) if it matters.
  Shared definitions and unstamped values rows use the `''` tenant
  sentinel so the unique indexes cover them. Clean break
  (pre-stable): use the fresh definitions gist as-is — no legacy
  table shim, no ALTER migration.
- Custom objects (dynamic, explicit opt-in): pass
  `customObjects: { objects, records }` stores
  (`createDrizzleCustomObjectStore` / `createDrizzleCustomRecordStore`,
  tables `custom_objects` / `custom_records` from the gist) to mount
  `/metadata/objects*` — runtime-defined objects (six metadata field
  types, no relation yet) plus validated records with equality
  filter + text search + sort + pagination (fail-loud query). Omit
  the stores and the routes 404. Tenancy mirrors definitions:
  single mode plain objects, one gate; multi mode shared (operator,
  `?shared=1`) + tenant-own overlay, records always tenant-owned,
  object delete blocked while records exist. Standalone:
  `createCustomObjectService({ objects, records, tenancy })`.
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
  on restart. A seed without `tenantId` is shared; with one it
  seeds that tenant's own definition (single mode rejects it).
- **Tenant settings / singleton**: `createSettingsService({ store, tenancy, defaults, validators })` + optional `createSettingsPlugin` (`/settings`, `/settings/:key`, default-deny). One JSON value per `(tenant, key)` in your own `settings` table (`declareSettingsTable` gist, `createDrizzleSettingsStore`); single mode is one bucket with no tenant argument, multi mode fails closed without a resolved tenant and never leaks across tenants. Company facts live here (`baseCurrency`, timezone, fiscal year); other packages depend on the contracts `SettingsService` interface only.
- This package replaces `@honocube/custom-fields` (clean break,
  pre-stable) — see the metadata guide's migration note.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
