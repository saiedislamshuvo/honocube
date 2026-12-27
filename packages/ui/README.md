# @honocube/ui

Unopinionated shadcn/ui presentation primitives for HonoCube.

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
npm install @honocube/ui
```

## Usage

```typescript
import { Button, Card } from "@honocube/ui";
```

Opt-in extras (charts, barcode/QR fields + scanner, analytics cards)
live behind a separate subpath so the primitives entry stays lean:

```typescript
import { MetricCard, scannerFieldRenderers } from "@honocube/ui/extras";
```

Migration: `@honocube/ui-extras` was merged into this package;
replace that import with `@honocube/ui/extras`.

Components are shadcn-style primitives (Button, Badge, Card, Table,
Dialog, Sheet, Tabs, Dropdown, Command, toast, …) over zinc design
tokens. One CSS import styles them — **no host Tailwind wiring
required**: the shipped stylesheet carries the tokens, a minimal
base, and the utility classes the components use, compiled to plain
CSS (`scripts/generate-styles.mjs`):

```css
@import "@honocube/ui/styles.css";
```

Override any token (`--primary`, `--background`, …) after importing
to re-theme; `.dark` selects the dark set. Hosts that already run
Tailwind keep working — the stylesheet also carries the Tailwind v4
`@source`/`@theme` mapping, and Tailwind is never a dependency of
this package or a forced version. Guide:
`apps/docs/docs/guides/frontend-getting-started.md`.

## Notes

- shadcn/ui-style presentation primitives (Radix-based). No data layer, no Honocube runtime coupling — pair with `@honocube/core` for headless state or use standalone.
- React 18/19 are peer dependencies. Version is still 0.0.0: not yet part of a published release train.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
