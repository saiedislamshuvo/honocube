# @honocube/automation

Low-code workflow automation for HonoCube — port-first, opt-in.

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
npm install @honocube/automation
```

## Usage

```typescript
import { createAutomationPlugin } from "@honocube/automation";
import {
  createDrizzleAutomationRuleStore,
  createDrizzleAutomationRunStore,
} from "@honocube/automation/drizzle";
import {
  declareAutomationRuleTable,
  declareAutomationRunTable,
} from "@honocube/automation/schema/postgres";

const app = createApp({
  adapter,
  plugins: [
    createAutomationPlugin({
      // Both stores are required — there is no implicit default.
      // Memory (createMemoryAutomationRuleStore /
      // createMemoryAutomationRunStore) is an explicit dev/test choice.
      ruleStore: createDrizzleAutomationRuleStore({ db, table: declareAutomationRuleTable() }),
      runStore: createDrizzleAutomationRunStore({ db, table: declareAutomationRunTable() }),
      authorize: (c, ctx) => !!ctx?.user?.isAdmin,
    }),
  ],
});
```

## Condition groups + delayed actions

Rules support flat `conditions` (AND by default, `matchAll: false` for OR)
plus AND/OR `conditionGroups` — "(status = paid AND total > 100) OR
(vip = true)" is two groups with `conditionGroupsMatchAll: false`.
Groups persist in the `condition_groups` columns (legacy tables without
them keep working; groups are simply absent).

An action with `delayMs` or `runAt` runs later through background jobs:
pass `jobs` to the engine/plugin and register
`createAutomationActionJob({ engine })` on the consumer. Without a jobs
client a delayed action fails honestly — it never runs immediately.
When the job fires the rule is re-checked (exists, enabled, same tenant).

## Notes

- Rules are tenant-scoped: a rule never fires for another tenant's events, and there are no global rules. Single-tenant deployments opt in with `tenancy: { mode: "single" }`.
- `webhook_post` actions go through the shared outbound-URL guard: https-only, private/metadata addresses denied, timeouts enforced. Internal endpoints need the explicit `allowPrivateHosts` opt-in.
- Tables: copy the per-dialect gists (Drizzle definitions + SQL, side by side) from the [feature-tables guide](https://honocube.com/docs/guides/feature-tables) into your schema/migration — Honocube never creates them. The `declareAutomationRuleTable` / `declareAutomationRunTable` factories from `@honocube/automation/schema/<dialect>` declare the same tables in code; existing tables with different property names work via `columns: { tenantId: "orgId" }`. JSON fields are native `jsonb`/`json` values on PostgreSQL/MySQL, JSON text on SQLite/D1; the run `timestamp` is epoch milliseconds (`bigint` on PostgreSQL/MySQL).

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
