# @honocube/custom-fields

Runtime custom field definitions for HonoCube — port-first, opt-in.

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Pre-1.0: the API may
change between minor releases until 1.0.

Peer dependencies (your copy runs): `drizzle-orm` `>=0.45.0`.

## Install

```bash
npm install @honocube/custom-fields
```

## Usage

```typescript
import { createCustomFieldsPlugin } from "@honocube/custom-fields";
import { createDrizzleCustomFieldDefStore } from "@honocube/custom-fields/drizzle";
import { declareCustomFieldTable } from "@honocube/custom-fields/schema/postgres";

const app = createApp({
  adapter,
  plugins: [
    createCustomFieldsPlugin({
      authorize: (c, ctx) => !!ctx?.user?.isAdmin,
      // A store is required — no implicit in-memory default.
      // createMemoryCustomFieldDefStore() is the explicit dev/test
      // choice; this Drizzle store is the durable wiring.
      store: createDrizzleCustomFieldDefStore({ db, table: declareCustomFieldTable() }),
    }),
  ],
});
```

## Notes

- Definitions and write validation are tenant-scoped; single-tenant deployments opt in with `tenancy: { mode: "single" }`.
- Table: copy the per-dialect gist (Drizzle definition + SQL, side by side) from the [feature-tables guide](https://honocube.com/docs/guides/feature-tables) into your schema/migration — Honocube never creates it. `declareCustomFieldTable` from `@honocube/custom-fields/schema/<dialect>` declares the same table in code; an existing table with different property names works via `columns: { tenantId: "orgId" }`.
- One definition per (collection, name, tenant) — enforced by a unique index; unstamped definitions use the `''` tenant sentinel so the index covers them. Check your table if you ran older shipped pg/mysql SQL (sqlite-derived, MySQL `TEXT PRIMARY KEY`): backfill `tenant_id = ''` where NULL, make it NOT NULL, and add the unique index.
- `definitions` seed into the provided store at boot (same id re-registers), so code-defined definitions overwrite same-id rows on restart.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
