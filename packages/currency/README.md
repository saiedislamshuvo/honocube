# @honocube/currency

Multi-currency catalog and FX conversion for HonoCube — port-first, honest rates.

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Pre-1.0: the API may
change between minor releases until 1.0.

Peer dependencies (your copy runs): `drizzle-orm` `>=0.45.0`.

## Install

```bash
npm install @honocube/currency
```

## Usage

```typescript
import { createCurrencyPlugin } from "@honocube/currency";

const app = createApp({
  adapter,
  plugins: [
    createCurrencyPlugin({
      // Required: currencies/rates/base are platform-GLOBAL data
      // shared by every tenant. Omitting scope throws at startup.
      scope: "global",
      authorize: (c, ctx, { action }) =>
        action === "read" ? !!ctx?.user : !!ctx?.user?.isPlatformAdmin,
      // store / rateStore: Drizzle stores from "@honocube/currency/drizzle"
      // for persistence beyond one process.
    }),
  ],
});
```

## Notes

- There is no per-tenant currency scope: gate `write` actions with a platform-admin check, as above.
- Rates are real data you supply (`exchangeRates`, `setRate`, or a `rateProvider` + `refreshRates()`) — Honocube ships none and never fabricates a rate.
- Schema DDL: `honocube generate currency` (sqlite), or `declareCurrencyTable` / `declareExchangeRateTable`.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
