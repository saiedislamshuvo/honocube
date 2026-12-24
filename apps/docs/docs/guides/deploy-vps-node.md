---
title: Deploy on a VPS with Node
---

# Deploy on a VPS with Node

The runnable starter for this guide is
[`examples/api-node`](https://github.com/saiedislamshuvo/honocube/tree/main/examples/api-node)
in the repo: a `posts` resource on SQLite/libSQL behind an
API-key gate, guarded docs, the shipped idempotency store, plus
systemd and Caddy deploy files. New to Honocube? Start with
[Installation](../getting-started/installation.md).

:::warning Unreleased main
These docs describe the current `main` branch, which is **not yet
published**. npm `latest` for `@honocube/api` is **2.0.2**, and the
other `@honocube/*` packages and APIs described here are not yet on
npm — install commands will not fetch the code these pages describe
until the next release. To try `main`, clone the monorepo and use
the workspace packages; expect breaking changes before release.
:::

## 1. Install and configure

```bash
npm install @honocube/api hono drizzle-orm zod @libsql/client @hono/node-server
cp .env.example .env
```

Set a real `API_KEY` (`openssl rand -hex 32`). The serving shape
is one line — Honocube returns a standard Hono app:

```typescript
import { serve } from "@hono/node-server";
serve({ fetch: api.fetch, port: 3000 });
```

## 2. Migrations: you own the schema

Honocube imposes no tables and ships no migration runner. The
example's `migrations/0001_init.sql` creates `posts` plus
`honocube_idempotency` (backing table for the shipped idempotency
store), and a tiny `src/migrate.ts` applies `migrations/*.sql` in
order, tracked in `_example_migrations`:

```bash
yarn migrate   # before starting a new release
```

Swap in drizzle-kit or your usual migration tool for a real
project; keep the Honocube opt-in tables in the same migrations.

## 3. systemd + Caddy

`deploy/honocube-api.service` runs the built app
(`node dist/index.js`) as a dedicated user, secrets in an
`EnvironmentFile` (root-owned, mode 600), restart on failure, and
basic hardening (`NoNewPrivileges`, `ProtectSystem=strict` with a
writable data directory).

`deploy/Caddyfile` puts Caddy in front: automatic HTTPS, reverse
proxy to `127.0.0.1:3000`, JSON access logs. The Node process
itself should not be exposed directly.

### `trustProxy`: only behind a proxy that overwrites headers

Forwarded headers (`x-forwarded-host`, `x-forwarded-for`, …) are
ignored by default (`trustProxy: false`) — otherwise any client
could spoof another tenant's host or IP. Set `TRUST_PROXY=true`
only when Caddy/nginx in front overwrites those headers (the
example Caddyfile does). If clients can reach Node directly,
leave it `false`.

## 4. `node-single` vs `node-multi`

Declare the deployment shape; Honocube does not sniff it:

- **`HONOCUBE_RUNTIME=node-single`** — one long-lived process.
  In-memory defaults (rate limit, idempotency, event bus, plugin
  stores) are correct and silent.
- **`HONOCUBE_RUNTIME=node-multi`** — several instances behind a
  load balancer. An *implicit* in-memory default throws at
  startup instead of silently splitting state per instance. Pass
  shared stores for every concern you enable: the example already
  passes `createSqliteIdempotencyStorage(adapter)` for
  idempotency; rate limiting needs a shared store (e.g.
  Redis/Upstash), realtime a shared event bus, plugins their
  Drizzle-backed stores. Explicitly passed memory stores are
  allowed with a warning; `state: { memoryStores: "allow" }` is
  the explicit opt-out. `strategy: "none"` also throws under
  `node-multi` unless explicitly allowed.

## 5. Database: SQLite file vs PostgreSQL/MySQL

- **SQLite/libSQL file** (`DATABASE_URL=file:./data/app.db`) is
  the simplest single-VPS choice: interactive transactions, no
  extra service. It cannot be shared across hosts — `node-multi`
  across machines needs a server database.
- **Turso/libSQL server** keeps the SQLite dialect and the shipped
  idempotency store while sharing one database across instances.
- **PostgreSQL / MySQL**: swap the Drizzle driver and adapter
  dialect; resource code does not change:

```typescript
import { drizzle } from "drizzle-orm/node-postgres";
import { createDrizzleAdapter } from "@honocube/api";

const adapter = createDrizzleAdapter(drizzle(process.env.DATABASE_URL), {
  dialect: "postgresql",
  driver: "node-postgres",
});
```

  With PostgreSQL/MySQL you also need matching opt-in tables
  (idempotency/write-guard/naming-counter DDL shapes are in the
  `@honocube/api` README; schema factories exist per dialect) and
  an idempotency storage over that database — the shipped store
  is SQLite/D1; other databases implement the
  `claim`/`complete`/`release` port (reference SQL in the README).
  Interactive transactions on these drivers also unlock
  transactional posting (`transactionalAfterTransition`), which
  batch-only drivers refuse.

## 6. Auth: API key in the example, your auth in production

Everything except `GET /health` requires the `x-api-key` header:
API-key middleware plus resource `authorize` and `docs.authorize`,
no `public: true`. Missing/wrong key: 401. No `API_KEY`
configured: 500, fail-closed. For per-user identity, resolve your
session/JWT in `getContext` / `AppConfig.auth` and tighten
`authorize` per resource/action — see [Auth](../core-concepts/auth.md).

## 7. Logs

The app logs to stdout/stderr (`createApp({ logger })` to plug in
your logger); systemd captures it in the journal
(`journalctl -u honocube-api`). Caddy access logs are JSON in the
example Caddyfile. Ship both to your log pipeline; do not log the
`x-api-key` header or request bodies with secrets.

## 8. Backup

Honocube ships no backup feature; use platform tooling (see
[Backup & Recovery](./backup-ops.md)):

```bash
sqlite3 ./data/app.db ".backup ./backups/app-$(date +%F).db"
pg_dump "$DATABASE_URL" -Fc -f honocube-$(date +%F).dump
```

Copy backups off the VPS, and restore into a scratch database
quarterly to prove they work.

## 9. Verify

```bash
curl https://api.example.com/health
curl -X POST https://api.example.com/posts \
  -H 'content-type: application/json' \
  -H "x-api-key: $API_KEY" \
  -d '{"title":"Hello Node","content":"First post"}'
curl https://api.example.com/posts -H "x-api-key: $API_KEY"
```

Docs live at `/docs` (spec at `/openapi.json`) behind the same key.
