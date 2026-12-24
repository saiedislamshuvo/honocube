# @honocube/notifications

Event-driven notification rules and multi-channel dispatch for HonoCube.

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
npm install @honocube/notifications
```

## Usage

```typescript
import { createNotificationsPlugin } from "@honocube/notifications";
import {
  createDrizzleNotificationStore,
  createDrizzleNotificationRuleStore,
} from "@honocube/notifications/drizzle";
import {
  declareNotificationTable,
  declareNotificationRuleTable,
} from "@honocube/notifications/schema/postgres";

const app = createApp({
  adapter,
  plugins: [
    createNotificationsPlugin({
      // Both stores are required — there is no implicit default.
      // Memory (createMemoryNotificationStore /
      // createMemoryNotificationRuleStore) is an explicit dev/test
      // choice. channelSenders: your email/slack/telegram/sms
      // adapters (in_app works out of the box).
      store: createDrizzleNotificationStore({ db, table: declareNotificationTable() }),
      ruleStore: createDrizzleNotificationRuleStore({ db, table: declareNotificationRuleTable() }),
      authorize: (c, ctx) => !!ctx?.user,
    }),
  ],
});
```

## Notes

- Rules and notifications are tenant-scoped — a rule never receives another tenant's events. Single-tenant deployments opt in with `tenancy: { mode: "single" }`.
- Tables: copy the per-dialect gists (Drizzle definitions + SQL, side by side) from the [feature-tables guide](https://honocube.com/docs/guides/feature-tables) into your schema/migration — Honocube never creates them. The `declareNotificationTable` / `declareNotificationRuleTable` factories from `@honocube/notifications/schema/<dialect>` declare the same tables in code; existing tables with different property names work via `columns: { tenantId: "orgId" }`. JSON fields are native `jsonb`/`json` values on PostgreSQL/MySQL, JSON text on SQLite/D1; `created_at` is epoch milliseconds (`bigint` on PostgreSQL/MySQL).

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
