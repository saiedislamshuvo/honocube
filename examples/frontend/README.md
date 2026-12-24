# Honocube frontend reference

A minimal runnable wiring of `@honocube/core` + `@honocube/app`
against the example backend's `posts` resource
([`../api-node`](../api-node), mounted at `/posts`). This is a
**reference to copy into your own app, not a turnkey product**:
routing, auth, branding, and Tailwind are yours. Guide:
[Frontend getting started](../../apps/docs/docs/guides/frontend-getting-started.md).

> **Unreleased main:** this page describes current `main`, not yet
> published. npm `latest` for `@honocube/api` is **2.0.2**; the
> frontend packages are not yet on npm. Clone the monorepo and use
> the workspace packages to try `main`.

## Run it (monorepo)

```bash
yarn install
yarn turbo run build --filter=@honocube/example-frontend

# Terminal 1 — example API (see ../api-node/README.md for setup)
API_KEY=dev-key yarn workspace @honocube/example-api-node dev:node

# Terminal 2 — frontend; the Vite proxy forwards /posts to the API
# and injects the x-api-key header server-side, so the shared key
# never reaches the browser bundle.
API_KEY=dev-key yarn workspace @honocube/example-frontend dev
# http://localhost:5173  (dashboard)  ·  /posts  (list)
```

`HONOCUBE_API_ORIGIN` overrides the proxy target
(default `http://localhost:3000`). `yarn build` + `yarn preview`
works the same way. For a separately served frontend, set
`VITE_API_BASE_URL` to your API origin — and replace the example's
shared API key with per-user session/JWT auth first; a shared
secret must never ship in a browser bundle.

## What it shows

- `src/honocube.ts` — the frontend config as its **own
  declaration**, separate from the backend resource: endpoint
  (resources live in routes), mirrored `methods`, a `permissions`
  config that default-hides ungranted methods, kernel-managed
  `systemFields`, optimistic-concurrency `versionControl`.
  Importing the backend definition instead is optional (guide).
- `src/App.tsx` — `ThemeProvider` + `AppProvider` (which sets up
  the TanStack QueryClient; pass your own via `queryClient` or an
  ancestor `QueryClientProvider` to share a cache) +
  `WorkspaceShell` + `WorkspacePage` behind a tiny pathname
  router.
- `src/AuditPage.tsx` — an **opt-in plugin screen**: `AuditTrailView`
  + `createAuditClient` imported from `@honocube/audit/ui` (the
  owning plugin package), wired to `GET /audit-logs`, rendered at
  `/audit`. `@honocube/app` itself depends on no plugin; each plugin
  ships screens behind its own `./ui` subpath.
- `src/styles.css` — imports the shipped
  `@honocube/app/styles.css` design tokens. This monorepo example
  has **no Tailwind dependency** (it would churn the workspace
  lockfile for every consumer), so it renders functional but
  unstyled as-is. In your copy: install Tailwind v4 +
  `@tailwindcss/vite`, add the plugin, uncomment
  `@import "tailwindcss";` — or use the Tailwind v3 config from
  the guide. No `@honocube/*` package depends on Tailwind.

## Tests

```bash
yarn test          # contract + render smoke + a real vite build
yarn check-types
```

The smoke test imports the built workspace packages; turbo's test
pipeline builds dependencies first (`yarn turbo run test
--filter=@honocube/example-frontend`).
