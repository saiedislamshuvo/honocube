# @honocube/media

Media asset metadata and bulk ZIP ingest for HonoCube — port-first.

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Pre-1.0: the API may
change between minor releases until 1.0.

Peer dependencies (your copy runs): `drizzle-orm` `>=0.45.0`.

## Install

```bash
npm install @honocube/media
```

## Usage

```typescript
import { createMediaPlugin } from "@honocube/media";

const app = createApp({
  adapter,
  runtime: "node-single",
  plugins: [
    createMediaPlugin({
      authorize: (c, ctx) => !!ctx?.user,
      // store: createDrizzleMediaAssetStore from "@honocube/media/drizzle"
    }),
  ],
});
```

## Notes

- Assets are tenant-scoped; single-tenant deployments opt in with `tenancy: { mode: "single" }`. Unsafe URLs (`javascript:`, `data:text/html`, …) are rejected.
- This package manages asset metadata and bulk ZIP ingest; binary storage itself stays behind your storage port/CDN.
- Schema DDL: `honocube generate media` (sqlite), or `declareMediaAssetTable`.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
