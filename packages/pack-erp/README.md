# @honocube/pack-erp

ERP domain pack for HonoCube — documents, inventory, org and finance widgets.

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Pre-1.0: the API may
change between minor releases until 1.0.

Peer dependencies (your copy runs): `react` `^18.0.0 || ^19.0.0`, `react-dom` `^18.0.0 || ^19.0.0`.

> **Not yet published:** this package is part of unreleased
> `main`. The install command below will not fetch this code until
> the next release (npm `latest` for `@honocube/api` is **2.0.2**).
> Clone the monorepo and use the workspace package meanwhile.

## Install

```bash
npm install @honocube/pack-erp
```

## Usage

```typescript
import { /* documents, inventory, org, finance widgets */ } from "@honocube/pack-erp";
// Subpath entries keep bundles honest:
// "@honocube/pack-erp/documents" | "/inventory" | "/org" | "/finance"
```

## Notes

- Domain widgets built on `@honocube/core` + `@honocube/ui` — this is an ERP *built on* Honocube, not part of the kernel. The kernel stays domain-free.
- React 18/19 are peer dependencies.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
