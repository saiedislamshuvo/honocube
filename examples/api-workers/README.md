# Honocube API on Cloudflare Workers + D1

A deployable starter: one `posts` resource on D1, API-key auth,
guarded docs, write-guard atomicity, and the shipped SQLite/D1
idempotency store. Full walkthrough:
[Deploy on Cloudflare Workers + D1](../../apps/docs/docs/guides/deploy-cloudflare-workers-d1.md).

> **Unreleased main:** this page describes current `main`, not yet
> published. npm `latest` for `@honocube/api` is **2.0.2**; the other
> `@honocube/*` packages/APIs here are not yet on npm, so install
> commands will not fetch this code until the next release. Clone the
> monorepo and use the workspace packages to try `main`.

## Setup (your project)

```bash
npm install @honocube/api hono drizzle-orm zod
npm install -D wrangler @cloudflare/workers-types
npx wrangler d1 create honocube-example
# put the printed database_id into wrangler.jsonc
npx wrangler secret put API_KEY
yarn db:migrate:local     # local D1
yarn db:migrate:remote    # production D1
yarn dev:workers          # wrangler dev
yarn deploy:workers       # wrangler deploy
```

`wrangler` is not a dependency of this monorepo example; the
scripts above call it from your project's install.

## Try it

```bash
curl localhost:8787/health
curl -X POST localhost:8787/posts \
  -H 'content-type: application/json' \
  -H "x-api-key: $API_KEY" \
  -d '{"title":"Hello Workers","content":"First post"}'
curl localhost:8787/posts -H "x-api-key: $API_KEY"
curl 'localhost:8787/posts/aggregate?metrics=count' -H "x-api-key: $API_KEY"
# docs (same key required): http://localhost:8787/docs
```

Without the header every resource/docs route answers 401; with no
`API_KEY` secret configured the API fails closed with 500.

## How it is wired

- `src/index.ts` — lazy per-isolate app; adapter is a per-request
  factory `(c) => createDrizzleAdapter(drizzle(c.env.DB), { dialect: "sqlite", driver: "d1" })`.
  `driver: "d1"` is explicit because constructor-name detection
  does not survive Workers bundling.
- `src/app.ts` — `createApi` factory: `runtime: "workers"` (implicit
  in-memory stores throw at startup instead of splitting per
  isolate), `atomicity: { writeGuard: true }` (CAS writes abort
  the D1 batch on version mismatch), API-key middleware +
  resource/docs `authorize`, `GET /health`.
- `migrations/0001_init.sql` — `posts`, `honocube_write_guard`,
  `honocube_idempotency`. Honocube creates none of these for you.
- Idempotency uses `createSqliteIdempotencyStorage(() => env.DB)`
  over the same D1 database, so isolates share one key space.

## Tests

```bash
yarn test          # vitest, in-memory libSQL + checked-in migration
yarn check-types
```

Tests prove the factory/auth/docs/idempotency behaviour; they do
not run live D1 or wrangler.
