# @honocube/currency

Multi-currency catalog and FX conversion for HonoCube — port-first, honest rates.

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
npm install @honocube/currency
```

## Usage

```typescript
import { createCurrencyPlugin } from "@honocube/currency";
import {
  createDrizzleCurrencyStore,
  createDrizzleExchangeRateStore,
} from "@honocube/currency/drizzle";
import {
  declareCurrencyTable,
  declareExchangeRateTable,
} from "@honocube/currency/schema/postgres";

const app = createApp({
  adapter,
  plugins: [
    createCurrencyPlugin({
      // Required: currencies/rates/base are platform-GLOBAL data
      // shared by every tenant. Omitting scope throws at startup.
      scope: "global",
      // Both stores are required (or an explicit manager —
      // createCurrencyManager() is the in-memory dev/test choice).
      store: createDrizzleCurrencyStore({ db, table: declareCurrencyTable() }),
      rateStore: createDrizzleExchangeRateStore({ db, table: declareExchangeRateTable() }),
      authorize: (c, ctx, { action }) =>
        action === "read" ? !!ctx?.user : !!ctx?.user?.isPlatformAdmin,
    }),
  ],
});
```

## Notes

- Currencies and rates are global: gate `write` actions with a platform-admin check, as above. A company's **base currency is a tenant setting** (`baseCurrency` key): wire a settings service (`createSettingsService` from `@honocube/metadata`, or any `SettingsService`) as `settings` and `manager.snapshot(amount, currency, { date, scope })` / `POST /currencies/snapshot` resolve it per tenant. Small single-currency apps skip settings and currency entirely.
- Rates are **dated** (`effectiveDate`, `YYYY-MM-DD`): `getRate`/`convert`/`listRates(date)` use the latest rate on or before the date. Store the `snapshot()` result on the transaction (`currency`, `exchangeRate`, `baseAmount`, `rateDate`, `rateSource`) — later rate changes never rewrite history.
- Rates are real data you supply: a platform admin sets them (`setRate(from, to, rate, source, { effectiveDate })`), or a provider refreshes them on a schedule — register `createCurrencyRateRefreshJob({ manager })` and enqueue daily from your cron (`enqueueCurrencyRateRefresh(jobs)`); the provider API key stays in your env/secret. Honocube ships no rates and no provider.
- Tables: copy the per-dialect gists (Drizzle definitions + SQL, side by side) from the [feature-tables guide](https://honocube.com/docs/guides/feature-tables) into your schema/migration — Honocube never creates them. The `declareCurrencyTable` / `declareExchangeRateTable` factories from `@honocube/currency/schema/<dialect>` declare the same tables in code; existing tables with different property names work via `columns: { isBase: "base" }`.
- Rates are exact decimals everywhere: `numeric`/`decimal(20, 10)` on PostgreSQL/MySQL, decimal `text` on SQLite/D1 (no exact decimal type there — never `real`); the port boundary is `DecimalString`. Existing SQLite tables created from the older gist have `real` rate columns: recreate `exchange_rates` from the current gist (clean break, no migration shipped) or rates keep binary-float storage. One base currency is enforced by a partial unique index on PostgreSQL/SQLite — **check your table** if you ran older shipped SQL: clear duplicate `is_base` rows, then add the index from the gist. MySQL has no partial indexes; there the transactional `setBaseCurrency` is the guard.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
