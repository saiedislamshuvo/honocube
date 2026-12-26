# @honocube/app

Workspace UI components for Honocube collections.

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Version 2.0.2: the API may
change between minor releases until 1.0.

Peer dependencies (your copy runs): `@tanstack/react-form` `^0.40.0 || ^1.0.0`, `@tanstack/react-query` `^5.0.0`, `@tanstack/react-table` `^8.0.0 || ^9.0.0`, `react` `^18.0.0 || ^19.0.0`, `react-dom` `^18.0.0 || ^19.0.0`.

> **Not yet published:** this package is part of unreleased
> `main`. The install command below will not fetch this code until
> the next release (npm `latest` for `@honocube/api` is **2.0.2**).
> Clone the monorepo and use the workspace package meanwhile.

## Install

```bash
npm install @honocube/app
```

## Usage

```tsx
import { AppProvider, ThemeProvider, WorkspacePage, WorkspaceShell } from "@honocube/app";
// Headless entry (no views): "@honocube/app/headless"
```

`AppProvider` sets up the TanStack QueryClient for you (explicit
`queryClient` prop wins, an ancestor `QueryClientProvider` is
reused, otherwise a default is created). Styling: import the
shipped design tokens once from your entry CSS — Tailwind is your
app's dependency, at your version; no `@honocube/*` package
depends on it:

```css
@import "tailwindcss"; /* Tailwind v4 hosts */
@import "@honocube/app/styles.css";
```

Runnable reference: `examples/frontend` in the monorepo. Guide:
`apps/docs/docs/guides/frontend-getting-started.md` (frontend
config separate from the backend definition, optional resource
import, Tailwind v3 config).

## Notes

- Workspace UI built on `@honocube/core` (headless data layer) + `@honocube/ui` (primitives) only — no plugin, chart, or domain-pack hard dependency. Buildable packages with tests; templates/turnkey packaging come later.
- Plugin screens are opt-in imports from the owning plugin package: `@honocube/audit/ui`, `@honocube/webhooks/ui`, `@honocube/automation/ui`, `@honocube/notifications/ui`, `@honocube/email/ui`, `@honocube/domains/ui`, `@honocube/media/ui`, `@honocube/metadata/ui`, `@honocube/import/ui` (each with a `create<Plugin>Client` data layer wired to the plugin's routes). Charts/barcode/QR: `@honocube/ui/extras`. ERP/domain widgets belong in your application. Plugin field types render in forms only via host-registered `fieldRenderers`.
- React 18/19 and TanStack Query/Table/Form are peer dependencies.
- The frontend is a proof of concept relative to the backend kernel — evaluate it as such; the headless `@honocube/api` + `@honocube/core` surface is the stable contract.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
