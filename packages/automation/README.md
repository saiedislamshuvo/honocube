# @honocube/automation

Low-code workflow automation for HonoCube — port-first, opt-in.

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Pre-1.0: the API may
change between minor releases until 1.0.

Peer dependencies (your copy runs): `drizzle-orm` `>=0.45.0`.

## Install

```bash
npm install @honocube/automation
```

## Usage

```typescript
import { createAutomationPlugin } from "@honocube/automation";

const app = createApp({
  adapter,
  runtime: "node-single", // declare it: implicit memory stores throw on workers/node-multi
  plugins: [
    createAutomationPlugin({
      authorize: (c, ctx) => !!ctx?.user?.isAdmin,
      // ruleStore / runStore: Drizzle stores from "@honocube/automation/drizzle"
      // for anything beyond a single process.
    }),
  ],
});
```

## Notes

- Rules are tenant-scoped: a rule never fires for another tenant's events, and there are no global rules. Single-tenant deployments opt in with `tenancy: { mode: "single" }`.
- `webhook_post` actions go through the shared outbound-URL guard: https-only, private/metadata addresses denied, timeouts enforced. Internal endpoints need the explicit `allowPrivateHosts` opt-in.
- Schema DDL: `honocube generate automation` (sqlite), or `declareAutomationRuleTable` / `declareAutomationRunTable`.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
