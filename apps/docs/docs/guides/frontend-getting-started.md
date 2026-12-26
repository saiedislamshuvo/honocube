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

## Binding: list, form, detail against the real contract

The views bind to the backend contract, not to guesses:

- **List** sends `sort=<field>&order=asc|desc`, `q` for search
  (the search box only renders when the backend resource configures
  `search.fields` — derived as `search: false` otherwise), filters
  only for allowlisted fields, and reads the flat pagination meta
  (`meta.total/page/limit/totalPages/hasNext`, cursors; a no-total
  response renders without invented totals).
- **Workflow** buttons render from the server-computed
  `allowedActions`, on detail **and** on list rows. The frontend
  never guesses which transitions a caller may run.
- **Opt-in operations appear only when mounted.** Trash/restore,
  aggregate summary, batch delete/transition/update, and import
  render only when the collection mirror declares those methods;
  calling an unmounted operation through the binding throws before
  any request. The headless binding is
  `createResourceBinding(collection, client)` /
  `useResourceBinding(collection)` with `list`, `detail`, `create`,
  `update`, `remove`, `restore`, `transition`, `batchCreate`,
  `batchUpdate`, `batchDelete`, `batchTransition`, `aggregate`,
  `importRows`, `auditTrail`, and the metadata operations below.
- **Runtime metadata fields** (`metadata: true` on the resource)
  bind automatically: definitions are fetched once, form/detail
  render them like declared fields (an "Additional fields" section
  appears under explicit layouts that do not place them), list
  values arrive in one bulk request per page, and writes nest
  under `metadata` on the wire. Endpoint bases default to
  `/metadata` and `/audit-logs` and are configurable per collection
  (`metadataEndpoint`, `auditEndpoint`).
- **Audit** activity in the detail side panel fetches the record's
  real trail when not controlled by props. Comments/attachments have
  no backend contract yet and stay controlled/local.

## Plugin screens are opt-in imports

`@honocube/app` depends only on `@honocube/core` + `@honocube/ui`.
Plugin screens live in the owning plugin package behind a `./ui`
subpath — one package per plugin, shared contract, API code and UI
code separate inside it:

```tsx
import { AuditTrailView, createAuditClient } from "@honocube/audit/ui";
import { WebhookManagerDialog, createWebhooksClient } from "@honocube/webhooks/ui";
import { MediaLibrary, mediaFieldRenderers } from "@honocube/media/ui";
import { ImportButton } from "@honocube/import/ui";
import { MetricCard, scannerFieldRenderers } from "@honocube/ui/extras";
```

Available: `audit`, `webhooks`, `automation`, `notifications`,
`email`, `domains`, `media`, `metadata`, `import` (each `./ui`).
Screens are controlled (props in, callbacks out); each package's
`create<Plugin>Client(apiClient)` wires those callbacks to the
plugin's real routes — pass e.g. `onSaveRule={client.saveRule}`.
Where the backend has no route (webhook delivery retry, automation
log clearing, single notification mark-read, binary media upload),
there is deliberately no client function and no fake success state:
the affordance renders only when the host supplies its own handler.
Import is the exception that proves the rule: it mounts no routes of
its own, and its dialog runs through the resource binding
(`POST /<resource>/import`, opt-in per resource).

Plugin field types render in generic forms only when registered:

```tsx
<FormView
  collection={products}
  fieldRenderers={{ ...mediaFieldRenderers, ...scannerFieldRenderers }}
/>
```

Unregistered image/media/barcode/qrcode fields fall back to a plain
input preserving the stored value. Chart cards and scanner widgets
come from `@honocube/ui/extras`; ERP/domain widgets belong in
your application. Neither is imported by core/app. There is no jobs admin screen.

## Permissions: grants in, presentation out

Permissions are a data layer with a configurable presentation.
Grants come from an explicit frontend mirror (`permissions: { … }`)
or are derived from the backend definition plus the host-known
actor:

```ts
export const posts = defineCollection({
  resource: postsResource, // declares roles/permissions per method
  endpoint: "/posts",
  actor: { roles: session.roles, permissions: session.permissions },
});
```

Derivation mirrors the server check: every present gate
(`roles`, per-method `permissions`, `authorize`) must pass, a
method with no covering policy is denied unless the resource is
`public`, and an `authorize` predicate the frontend cannot
evaluate derives **denied** unless the host supplies
`actor.authorize(method)`. Unknown is never granted. Field-level
rules derive too: `hidden`/read-denied fields do not render,
write-denied fields are read-only, and explicit frontend field
config still wins.

Denied operations are **hidden by default**. Customize per
collection or app-wide when discoverability matters more:

```ts
defineCollection({
  // …
  permissionPresentation: { delete: "disable", aggregate: "show" },
});

defineApp({
  // …
  permissions: { presentation: "disable" }, // app-wide default
});
```

`disable` renders the control disabled; `show` renders it enabled
and lets the server answer (403 surfaces as an error). Unmounted
opt-in methods are always hidden regardless of presentation.
Presentation never grants access — the server authorizes every
request exactly as before.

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
