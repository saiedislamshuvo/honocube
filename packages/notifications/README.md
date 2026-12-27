# @honocube/notifications

Per-user notification rules with in-app inbox and email dispatch for HonoCube.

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
import { createNotificationEmailChannel } from "@honocube/email";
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
      // choice.
      store: createDrizzleNotificationStore({ db, table: declareNotificationTable() }),
      ruleStore: createDrizzleNotificationRuleStore({ db, table: declareNotificationRuleTable() }),
      // Required: turn a rule audience (one user / a role / everyone
      // in the tenant) into recipients from YOUR user table. Include
      // `email` for the email channel. One inbox row per recipient.
      resolveRecipients: async (audience, { tenantId }) =>
        listUsers(audience, tenantId), // [{ id, email? }]
      // Email channel only (Slack/SMS later): notifications decide
      // who/what, @honocube/email renders and sends.
      emailChannel: createNotificationEmailChannel({ store: emailStore, sender }),
      authorize: (c, ctx) => !!ctx?.user,
    }),
  ],
});
```

## Notes

- **Per-user inbox:** every notification row has a required `recipient_id`; list/unread/read/delete only ever touch the signed-in user's own rows (no resolved user = 403). Rules carry an `audience` — `{ type: "user", userId }`, `{ type: "role", role }`, or `{ type: "all" }` — resolved through your `resolveRecipients`.
- Channels are `in_app` and `email` only. An email channel may name an `emailTemplateId` from `@honocube/email`; without one, the rule's title/body are sent. Unsupported channels are rejected loudly.
- Rules and notifications are tenant-scoped when tenancy is enabled — a rule never receives another tenant's events, and recipients resolve inside the event's tenant. Single-tenant deployments opt in with `tenancy: { mode: "single" }` and stay per-user.
- Tables: copy the per-dialect gists (Drizzle definitions + SQL, side by side) from the [feature-tables guide](https://honocube.com/docs/guides/feature-tables) into your schema/migration — Honocube never creates them. The `declareNotificationTable` / `declareNotificationRuleTable` factories from `@honocube/notifications/schema/<dialect>` declare the same tables in code; existing tables with different property names work via `columns: { tenantId: "orgId" }`. JSON fields are native `jsonb`/`json` values on PostgreSQL/MySQL, JSON text on SQLite/D1; `created_at` is epoch milliseconds (`bigint` on PostgreSQL/MySQL).

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
