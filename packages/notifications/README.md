# @honocube/notifications

Event-driven notification rules and multi-channel dispatch for HonoCube.

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Pre-1.0: the API may
change between minor releases until 1.0.

Peer dependencies (your copy runs): `drizzle-orm` `>=0.45.0`.

## Install

```bash
npm install @honocube/notifications
```

## Usage

```typescript
import { createNotificationsPlugin } from "@honocube/notifications";

const app = createApp({
  adapter,
  runtime: "node-single",
  plugins: [
    createNotificationsPlugin({
      authorize: (c, ctx) => !!ctx?.user,
      // store / ruleStore: Drizzle stores from
      // "@honocube/notifications/drizzle"; channelSenders: your
      // email/slack/telegram/sms adapters (in_app works out of the box).
    }),
  ],
});
```

## Notes

- Rules and notifications are tenant-scoped — a rule never receives another tenant's events. Single-tenant deployments opt in with `tenancy: { mode: "single" }`.
- Schema DDL: `honocube generate notifications` (sqlite), or `declareNotificationTable` / `declareNotificationRuleTable`.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
