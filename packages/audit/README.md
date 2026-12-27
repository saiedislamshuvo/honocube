# @honocube/audit

Activity logging and mutation audit trail for HonoCube — port-first, opt-in, zero schema imposed by the kernel.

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
npm install @honocube/audit
```

## Usage

```typescript
import { createAuditPlugin } from "@honocube/audit";
import { createDrizzleAuditLogStore } from "@honocube/audit/drizzle";
import { declareAuditTable } from "@honocube/audit/schema/postgres";

const auditLogs = declareAuditTable(); // your table, in your schema

const app = createApp({
  adapter,
  plugins: [
    createAuditPlugin({
      // A store is required — there is no implicit default. Memory
      // (createMemoryAuditLogStore) is an explicit dev/test choice.
      store: createDrizzleAuditLogStore({ db, table: auditLogs }),
      authorize: (c, ctx) => !!ctx?.user?.isAdmin,
    }),
  ],
});
```

## Retention + export

Nothing is deleted implicitly. `applyAuditRetention({ store, scope,
olderThanDays, archive })` hands expiring entries to your `archive`
callback first (throwing aborts), then deletes them — one tenant scope,
or `SYSTEM_TENANT_SCOPE` operator-wide. Schedule it with
`createAuditRetentionJob({ store, olderThanDays })` + `defineSchedule`
from `@honocube/jobs`. Custom stores need `deleteOlderThan`; retention
refuses honestly without it.

`GET /audit-logs/export?format=csv|json` exports tenant-scoped entries
(field diffs preserved, `limit` up to 10000); `auditEntriesToCsv` and
the UI client's `exportEntries`/`exportCsvUrl` cover the client side.

## Notes

- Routes are fail-closed: pass `authorize` (third argument carries `read|write|clear|send`) or, demo-only, `public: true`.
- Entries are tenant-scoped; cross-tenant reads answer 404 and an unresolved tenant answers 403.
- Table: copy the per-dialect gist (Drizzle definition + SQL, side by side) from the [feature-tables guide](https://honocube.com/docs/guides/feature-tables) into your schema/migration — Honocube never creates it. The `declareAuditTable` factory from `@honocube/audit/schema/<dialect>` declares the same table in code; an existing table with different property names works via `columns: { tenantId: "orgId" }`. Check your table if you ran older shipped SQL: JSON fields are native `jsonb`/`json` values now, not JSON strings.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
