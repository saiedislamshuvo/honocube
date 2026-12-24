# Honocube API on Node (VPS)

A deployable starter: one `posts` resource on SQLite/libSQL,
API-key auth, guarded docs, the shipped SQLite idempotency
store, and the `@honocube/audit` table-owning plugin wired end
to end (factory table in `src/schema.ts`, gist SQL in
`migrations/0002_audit_logs.sql`, typed Drizzle store in
`src/db.ts`, plugin + `audit: { enabled: true }` in
`src/app.ts` — post mutations land in your `audit_logs` table,
readable at `GET /audit-logs` behind the same API key), with
systemd + Caddy deploy files. Full walkthrough:
[Deploy on a VPS with Node](../../apps/docs/docs/guides/deploy-vps-node.md).

> **Unreleased main:** this page describes current `main`, not yet
> published. npm `latest` for `@honocube/api` is **2.0.2**; the other
> `@honocube/*` packages/APIs here are not yet on npm, so install
> commands will not fetch this code until the next release. Clone the
> monorepo and use the workspace packages to try `main`.

## Setup (your project)

```bash
npm install @honocube/api @honocube/audit hono drizzle-orm zod @libsql/client @hono/node-server
cp .env.example .env   # set a real API_KEY
yarn migrate           # applies migrations/*.sql to DATABASE_URL
yarn dev:node          # build + node dist/index.js
```

`@hono/node-server` is not a dependency of this monorepo example;
`src/index.ts` loads it with a dynamic import and prints the
install command if it is missing. The serving shape is one line:
`serve({ fetch: api.fetch, port })`.

## Try it

```bash
curl localhost:3000/health
curl -X POST localhost:3000/posts \
  -H 'content-type: application/json' \
  -H "x-api-key: $API_KEY" \
  -d '{"title":"Hello Node","content":"First post"}'
curl localhost:3000/posts -H "x-api-key: $API_KEY"
curl 'localhost:3000/posts/aggregate?metrics=count' -H "x-api-key: $API_KEY"
# docs (same key required): http://localhost:3000/docs
```

Without the header every resource/docs route answers 401; with no
`API_KEY` configured the API fails closed with 500.

## Deploy (VPS)

- `deploy/honocube-api.service` — systemd unit (adjust user/paths,
  `EnvironmentFile` holds the secrets, mode 600).
- `deploy/Caddyfile` — Caddy reverse proxy with automatic HTTPS.
  Caddy overwrites `x-forwarded-*`, which is what makes
  `TRUST_PROXY=true` safe; leave it `false` without such a proxy.
- Run `yarn migrate` before starting a new release.
- One instance: `HONOCUBE_RUNTIME=node-single`. Several instances:
  `node-multi` plus a shared database (Turso/libSQL server,
  PostgreSQL, or MySQL — a local SQLite file cannot be shared
  across hosts) and shared stores for any rate-limit/event-bus/
  plugin state you enable. Implicit in-memory defaults throw at
  startup under `node-multi` instead of silently splitting.

## Tests

```bash
yarn test          # vitest, in-memory libSQL + checked-in migration
yarn check-types
```
