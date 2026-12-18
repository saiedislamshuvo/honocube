# @honocube/contracts

Shared types, ports and pure helpers for HonoCube — the one definition site consumed by @honocube/api and @honocube/core.

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Version 2.0.2: the API may
change between minor releases until 1.0.

## Install

```bash
npm install @honocube/contracts
```

## Usage

```typescript
import type { Plugin, PluginContext } from "@honocube/contracts";
// Pure helpers are exported too, e.g. the outbound-URL guard and
// tenant-scope helpers shared by the kernel and plugin packages.
```

## Notes

- Zero runtime dependencies — this is the one definition site for the types, ports, and pure helpers consumed by `@honocube/api`, `@honocube/core`, and the plugin packages.
- Most applications never import this directly; plugin authors and custom store/adapter implementers do.
- The `Plugin` contract here is what `createApp({ plugins })` mounts; `authorize` hooks receive an action (`read|write|clear|send`).

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
