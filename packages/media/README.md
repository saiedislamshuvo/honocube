# @honocube/media

Media asset metadata and bulk ZIP ingest for HonoCube — port-first.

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
npm install @honocube/media
```

## Usage

```typescript
import { createMediaPlugin } from "@honocube/media";
import { createDrizzleMediaAssetStore } from "@honocube/media/drizzle";
import { declareMediaAssetTable } from "@honocube/media/schema/postgres";

const app = createApp({
  adapter,
  plugins: [
    createMediaPlugin({
      // A store is required — there is no implicit default. Memory
      // (createMemoryMediaAssetStore) is an explicit dev/test choice.
      store: createDrizzleMediaAssetStore({ db, table: declareMediaAssetTable() }),
      authorize: (c, ctx) => !!ctx?.user,
    }),
  ],
});
```

## Notes

- Assets are tenant-scoped; single-tenant deployments opt in with `tenancy: { mode: "single" }`. Unsafe URLs (`javascript:`, `data:text/html`, …) are rejected.
- This package manages asset metadata and bulk ZIP ingest; binary storage itself stays behind your storage port/CDN.
- Table: copy the per-dialect gist (Drizzle definition + SQL, side by side) from the [feature-tables guide](https://honocube.com/docs/guides/feature-tables) into your schema/migration — Honocube never creates it. The `declareMediaAssetTable` factory from `@honocube/media/schema/<dialect>` declares the same table in code; an existing table with different property names works via `columns: { tenantId: "orgId" }`. `size` is `bigint` on PostgreSQL/MySQL. There is no attachments table yet: `collection`/`record_id` carry the record link.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
