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

const app = createApp({
  adapter,
  runtime: "node-single",
  plugins: [
    createCustomFieldsPlugin({
      authorize: (c, ctx) => !!ctx?.user?.isAdmin,
      // store: createDrizzleCustomFieldDefStore from
      // "@honocube/custom-fields/drizzle" for persistence.
    }),
  ],
});
```

## Notes

- Definitions and write validation are tenant-scoped; single-tenant deployments opt in with `tenancy: { mode: "single" }`.
- Schema DDL: `honocube generate custom-fields --dialect sqlite|postgres|mysql`, or `declareCustomFieldTable`.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
