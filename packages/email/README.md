# @honocube/email

Transactional email templates and rendering for HonoCube — port-first.

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Pre-1.0: the API may
change between minor releases until 1.0.

Peer dependencies (your copy runs): `drizzle-orm` `>=0.45.0`.

## Install

```bash
npm install @honocube/email
```

## Usage

```typescript
import { createEmailPlugin } from "@honocube/email";
import { createDrizzleEmailTemplateStore } from "@honocube/email/drizzle";
import { declareEmailTemplateTable } from "@honocube/email/schema/postgres";

const app = createApp({
  adapter,
  plugins: [
    createEmailPlugin({
      // A store is required — there is no implicit default. Memory
      // (createMemoryEmailTemplateStore) is an explicit dev/test choice.
      store: createDrizzleEmailTemplateStore({ db, table: declareEmailTemplateTable() }),
      authorize: (c, ctx) => !!ctx?.user?.isAdmin,
      // sender: your EmailPort adapter (Resend/SES/…) for the send route.
    }),
  ],
});
```

## Notes

- Templates are tenant-scoped; single-tenant deployments opt in with `tenancy: { mode: "single" }`.
- Sending is a port — no vendor SDK is bundled; without a `sender` the send route is unavailable rather than simulated.
- Table: copy the per-dialect gist (Drizzle definition + SQL, side by side) from the [feature-tables guide](https://honocube.com/docs/guides/feature-tables) into your schema/migration — Honocube never creates it. The `declareEmailTemplateTable` factory from `@honocube/email/schema/<dialect>` declares the same table in code; an existing table with different property names works via `columns: { tenantId: "orgId" }`. JSON fields are native `jsonb`/`json` on PostgreSQL/MySQL, JSON text on SQLite/D1; `created_at`/`updated_at` are epoch milliseconds (`bigint` on PostgreSQL/MySQL).
- `layout_id` is an external reference to an operator-owned layout — there is no layouts table and the id is never validated; resolve it in your render path or pass `defaultLayout`. There is no sent-email log table.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
