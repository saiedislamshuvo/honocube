# @honocube/ui

Unopinionated shadcn/ui presentation primitives for HonoCube.

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Pre-1.0: the API may
change between minor releases until 1.0.

Peer dependencies (your copy runs): `react` `^18.0.0 || ^19.0.0`, `react-dom` `^18.0.0 || ^19.0.0`.

## Install

```bash
npm install @honocube/ui
```

## Usage

```typescript
import { Button, Card } from "@honocube/ui";
```

## Notes

- shadcn/ui-style presentation primitives (Radix-based). No data layer, no Honocube runtime coupling — pair with `@honocube/core` for headless state or use standalone.
- React 18/19 are peer dependencies. Version is still 0.0.0: not yet part of a published release train.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
