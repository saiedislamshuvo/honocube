---
title: Frontend Getting Started
---

# Frontend Getting Started

The runnable reference for this guide is
[`examples/frontend`](https://github.com/saiedislamshuvo/honocube/tree/main/examples/frontend):
a minimal Vite + React wiring of `@honocube/core` (headless data
layer) and `@honocube/app` (reference workspace UI) against the
example backend's `posts` resource. It is **reference wiring to
copy into your own app, not a turnkey product** — routing, auth,
branding, and Tailwind are yours, and templates/turnkey packaging
come later.

:::warning Unreleased main
These docs describe the current `main` branch, which is **not yet
published**. npm `latest` for `@honocube/api` is **2.0.2**, and the
frontend packages are not yet on npm — install commands will not
fetch this code until the next release. To try `main`, clone the
monorepo and use the workspace packages.
:::

## The frontend config is its own declaration

Separation first: the frontend declares what it needs, separately
from the backend resource definition. The two can live in
different repos and deploy independently; the contract between
them is the HTTP route plus the facts you mirror.

```ts
import { defineApp, defineCollection } from "@honocube/core";

export const posts = defineCollection({
  name: "posts",
  label: "Posts",
  singular: "Post",
  // Resources live in routes: the backend mounts this one at
  // /posts, not the /api/<name> default.
  endpoint: "/posts",
  // Mirror the backend methods so the UI never offers an operation
  // the server did not mount (opt-in methods are never guessed).
  methods: ["list", "detail", "create", "update", "delete", "aggregate"],
  // A present permissions config default-hides every method it does
  // not explicitly grant (aggregate stays hidden here).
  // Presentation only — the server still authorizes every request.
  permissions: { list: true, detail: true, create: true, update: true, delete: true },
  systemFields: ["id", "version"],
  versionControl: { field: "version" },
  fields: {
    id: { type: "number", label: "ID", readOnly: true },
    title: { type: "text", label: "Title", required: true },
    content: { type: "textarea", label: "Content" },
    version: { type: "number", label: "Version", readOnly: true },
  },
  table: { columns: ["id", "title", "content"] },
});

export const app = defineApp({
  title: "My App",
  apiBaseUrl: "https://api.example.com",
  collections: [posts],
});
```

### Importing the backend definition is optional

If your monorepo already shares definitions, you may import the
backend resource instead of mirroring by hand — derivation fills
in methods, workflow, metadata opt-in, and kernel-managed fields,
and explicit frontend config still wins:

```ts
import { defineCollection } from "@honocube/core";
// Your shared backend definition (optional — see above).
import { postsResource } from "./shared/posts-resource";

export const posts = defineCollection({
  resource: postsResource,
  endpoint: "/posts",
  fields: {
    // Frontend-only customization layered over the derived fields.
    title: { label: "Headline" },
  },
});
```

Customize freely either way: labels, columns, views, and
permissions are frontend concerns and never require a backend
change.

## Providers: AppProvider owns the QueryClient

Collection hooks run on TanStack Query. `AppProvider` sets the
QueryClient up for you — no separate provider boilerplate:

```tsx
import { AppProvider, ThemeProvider, WorkspacePage, WorkspaceShell } from "@honocube/app";

export function Root({ pathname, navigate }) {
  const slug = pathname.split("/").filter(Boolean);
  return (
    <ThemeProvider>
      <AppProvider app={app}>
        <WorkspaceShell app={app} pathname={pathname} onNavigate={navigate}>
          <WorkspacePage app={app} params={{ slug }} onNavigate={navigate} />
        </WorkspaceShell>
      </AppProvider>
    </ThemeProvider>
  );
}
```

QueryClient resolution order: an explicit `queryClient` prop wins;
otherwise an ancestor `QueryClientProvider` you already render is
reused as-is (never shadowed with a second cache); otherwise a
default client is created once for the provider. Pass your own
when you want custom defaults, devtools, or a cache shared with
non-Honocube queries. React, ReactDOM, and TanStack Query/Table/
Form are peer dependencies — your copies run.

## Styling: shipped tokens, your Tailwind

Components use Tailwind utility classes over semantic design
tokens (`bg-primary`, `text-muted-foreground`, `border-border`,
…). Tailwind itself is **not** a dependency of any `@honocube/*`
package and no version is forced. The contract is the shipped
stylesheet `@honocube/app/styles.css` (which re-exports
`@honocube/ui/styles.css`): token values for light and `.dark`,
a minimal base, and the Tailwind v4 theme mapping. Override any
token after importing it to re-theme.

### Tailwind v4

```css
@import "tailwindcss";
@import "@honocube/app/styles.css";
```

The shipped stylesheet points Tailwind's scanner at the packages'
built output (`@source`), so utilities used inside components are
generated. If any are ever missing in your build, add explicit
sources (adjust the relative path to your entry CSS):

```css
@source "../node_modules/@honocube/app/dist";
@source "../node_modules/@honocube/ui/dist";
```

### Tailwind v3

Import the tokens from your entry CSS, then teach Tailwind where
the classes live and what the token colors mean:

```css
@import "@honocube/app/styles.css";
@tailwind base;
@tailwind components;
@tailwind utilities;

@layer base {
  * {
    @apply border-border;
  }
}
```

```js
// tailwind.config.js
const token = (name) => `hsl(var(--${name}) / <alpha-value>)`;

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ["class"],
  content: [
    "./src/**/*.{ts,tsx}",
    "./node_modules/@honocube/app/dist/**/*.js",
    "./node_modules/@honocube/ui/dist/**/*.js",
  ],
  theme: {
    extend: {
      colors: {
        background: token("background"),
        foreground: token("foreground"),
        card: { DEFAULT: token("card"), foreground: token("card-foreground") },
        popover: { DEFAULT: token("popover"), foreground: token("popover-foreground") },
        primary: { DEFAULT: token("primary"), foreground: token("primary-foreground") },
        secondary: { DEFAULT: token("secondary"), foreground: token("secondary-foreground") },
        muted: { DEFAULT: token("muted"), foreground: token("muted-foreground") },
        accent: { DEFAULT: token("accent"), foreground: token("accent-foreground") },
        destructive: { DEFAULT: token("destructive"), foreground: token("destructive-foreground") },
        border: token("border"),
        input: token("input"),
        ring: token("ring"),
        sidebar: {
          DEFAULT: token("sidebar"),
          foreground: token("sidebar-foreground"),
          primary: token("sidebar-primary"),
          "primary-foreground": token("sidebar-primary-foreground"),
          accent: token("sidebar-accent"),
          "accent-foreground": token("sidebar-accent-foreground"),
          border: token("sidebar-border"),
          ring: token("sidebar-ring"),
        },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
    },
  },
};
```

Overlay enter/exit animations (`animate-in`, `fade-in-0`, …) come
from the usual animate plugin for your Tailwind version
(`tw-animate-css` for v4, `tailwindcss-animate` for v3). Without
it overlays still work, they just do not animate.

## Run the reference

```bash
yarn install
yarn turbo run build --filter=@honocube/example-frontend

# Terminal 1 — example API
API_KEY=dev-key yarn workspace @honocube/example-api-node dev:node

# Terminal 2 — frontend (Vite proxy injects x-api-key server-side;
# the shared key never reaches the browser bundle)
API_KEY=dev-key yarn workspace @honocube/example-frontend dev
```

The monorepo example has no Tailwind dependency (it would churn
the workspace lockfile for every consumer), so it renders
functional but unstyled until you add Tailwind in your copy as
above. Before serving a frontend separately, replace the example
backend's starter-grade shared API key with per-user session/JWT
auth — a shared secret must never ship in a browser bundle.

## What is deliberately not here

No turnkey app, no brand code, no jobs screen, and no chart/gantt
views in the core UI (charts are a plugin concern). The packages
are buildable and tested; publish happens only when the surface
is stable, and templates come after that.
