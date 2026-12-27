# @honocube/media

Media assets for HonoCube — metadata, real uploads (S3/R2/local), bulk ZIP ingest. Port-first.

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
import { createMediaPlugin, createR2Storage, createLocalStorage } from "@honocube/media";
import { createDrizzleMediaAssetStore } from "@honocube/media/drizzle";
import { declareMediaAssetTable } from "@honocube/media/schema/postgres";

const app = createApp({
  adapter,
  plugins: [
    createMediaPlugin({
      // A store is required — there is no implicit default. Memory
      // (createMemoryMediaAssetStore) is an explicit dev/test choice.
      store: createDrizzleMediaAssetStore({ db, table: declareMediaAssetTable() }),
      // Binary storage: R2/S3 presigned direct upload, or local disk.
      // Keys are your secrets, from the environment — never stored.
      storage: createR2Storage({
        accountId: env.R2_ACCOUNT_ID, bucket: env.R2_BUCKET,
        accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY,
        publicBaseUrl: env.R2_PUBLIC_BASE_URL, // optional, public assets
      }),
      // VPS / small app instead: storage: createLocalStorage({ root: "./uploads" }),
      authorize: (c, ctx) => !!ctx?.user,
    }),
  ],
});
```

## Notes

- Assets are tenant-scoped; single-tenant deployments opt in with `tenancy: { mode: "single" }`. Unsafe URLs (`javascript:`, `data:text/html`, …) are rejected.
- Upload flow: `POST /media/uploads` (type/size checked, tenant-prefixed key) -> presigned PUT direct to S3/R2, or multipart `POST /media/uploads/direct` on local disk -> `POST /media/uploads/confirm` verifies the object exists with the declared size/type before the `media_assets` row is written. Private assets (`isPrivate`) download via `GET /media/:id/download` (signed URL or streamed); public assets use `publicBaseUrl` when set. Delete removes the stored file and the row — if the file delete fails, the row is kept and the error is returned, never a silent orphan. UI: `createMediaClient(api).uploadAsset(file)` runs the whole flow.
- Without a `storage` adapter, assets can still be registered by URL (`POST /media`) as before.
- Table: copy the per-dialect gist (Drizzle definition + SQL, side by side) from the [feature-tables guide](https://honocube.com/docs/guides/feature-tables) into your schema/migration — Honocube never creates it. The `declareMediaAssetTable` factory from `@honocube/media/schema/<dialect>` declares the same table in code; an existing table with different property names works via `columns: { tenantId: "orgId" }`. `size` is `bigint` on PostgreSQL/MySQL. There is no attachments table yet: `collection`/`record_id` carry the record link.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
