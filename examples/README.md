# Honocube examples

Deployable API starters plus a runnable frontend reference. Each
API starter is a complete `posts` resource behind an API-key gate
— no `public: true` anywhere — with guarded OpenAPI docs,
idempotency, migrations and tests. Copy one into your own project
and replace `posts` with your resources. The frontend example is
reference wiring against that same `posts` resource, not a
turnkey app.

> **Unreleased main:** this page describes current `main`, not yet
> published. npm `latest` for `@honocube/api` is **2.0.2**; the other
> `@honocube/*` packages/APIs here are not yet on npm, so install
> commands will not fetch this code until the next release. Clone the
> monorepo and use the workspace packages to try `main`.

| Example | Runtime | Database | Guide |
| :--- | :--- | :--- | :--- |
| [`api-workers/`](./api-workers) | Cloudflare Workers | D1 | [Deploy on Cloudflare Workers + D1](../apps/docs/docs/guides/deploy-cloudflare-workers-d1.md) |
| [`api-node/`](./api-node) | Node (VPS) | SQLite/libSQL file (PostgreSQL/MySQL swap documented) | [Deploy on a VPS with Node](../apps/docs/docs/guides/deploy-vps-node.md) |
| [`frontend/`](./frontend) | Vite + React (reference) | — (talks to `api-node`) | [Frontend getting started](../apps/docs/docs/guides/frontend-getting-started.md) |

Shared shape:

- `src/schema.ts` — your Drizzle tables plus the opt-in Honocube
  tables the deployment uses (write guard / idempotency; the Node
  example also wires the `@honocube/audit` plugin end to end —
  factory table, gist migration, typed store, plugin mount).
- `src/app.ts` — `createApi(...)` factory: `GET /health`
  (unauthenticated probe) + the Honocube API behind API-key
  middleware, resource `authorize`, and docs `authorize`.
- `src/index.ts` — platform entrypoint wiring env/bindings in.
- `migrations/` — checked-in SQL creating exactly those tables.
- `tests/` — the factory exercised via `app.request(...)` against
  in-memory libSQL with the checked-in migration.

Auth note: the API key is a starter-grade shared secret so the
examples deploy safely as-is. For per-user identity, replace the
middleware/`getContext` with your session or JWT resolution
(`AppConfig.auth`) and tighten `authorize` per resource/action.

Dependency note: `wrangler`, `@hono/node-server`, and Tailwind
are intentionally **not** dependencies of these examples in this
monorepo (they would churn the workspace lockfile for tooling the
tests don't need). Each example README names the one install
command for your own project; example code typechecks and tests
pass without them. The frontend example therefore renders
functional but unstyled until you add Tailwind in your copy.
