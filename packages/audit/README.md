# @honocube/audit

Activity logging and mutation audit trail for HonoCube — port-first, opt-in, zero schema imposed by the kernel.

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Pre-1.0: the API may
change between minor releases until 1.0.

Peer dependencies (your copy runs): `drizzle-orm` `>=0.45.0`.

## Install

```bash
npm install @honocube/audit
```

## Usage

```typescript
import { createAuditPlugin, createMemoryAuditLogStore } from "@honocube/audit";

const app = createApp({
  adapter,
  plugins: [
    createAuditPlugin({
      // A store is required — there is no implicit default.
      // Memory is for dev/tests; use the Drizzle store in production:
      // createDrizzleAuditLogStore from "@honocube/audit/drizzle".
      store: createMemoryAuditLogStore(),
      authorize: (c, ctx) => !!ctx?.user?.isAdmin,
    }),
  ],
});
```

## Notes

- Routes are fail-closed: pass `authorize` (third argument carries `read|write|clear|send`) or, demo-only, `public: true`.
- Entries are tenant-scoped; cross-tenant reads answer 404 and an unresolved tenant answers 403.
- Schema DDL: `honocube generate audit --dialect sqlite|postgres|mysql`, or the `declareAuditTable` factory from `@honocube/audit/schema/<dialect>`.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
