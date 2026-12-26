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

Components use Tailwind utility classes over semantic design
tokens. Import the shipped tokens once from your entry CSS
(Tailwind itself is your app's dependency — this package does not
depend on it or force a version):

```css
@import "tailwindcss"; /* Tailwind v4 hosts */
@import "@honocube/ui/styles.css";
```

Tailwind v3 hosts: content/theme config in
`apps/docs/docs/guides/frontend-getting-started.md`.

## Notes

- shadcn/ui-style presentation primitives (Radix-based). No data layer, no Honocube runtime coupling — pair with `@honocube/core` for headless state or use standalone.
- React 18/19 are peer dependencies. Version is still 0.0.0: not yet part of a published release train.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
