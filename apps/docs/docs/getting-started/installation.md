# Installation

Honocube is a headless resource framework on Hono + Drizzle: you define
resources over your own tables, it mounts the API. This page gets a
runnable app up; the snippet below is executed by
`packages/api/tests/docs/quickstart.test.ts`, so it returns 200s as
written.

:::warning Unreleased main
These docs describe the current `main` branch, which is **not yet
published**. npm `latest` for `@honocube/api` is **2.0.2**, and the
other `@honocube/*` packages and APIs described here are not yet on
npm — install commands will not fetch the code these pages describe
until the next release. To try `main`, clone the monorepo and use
the workspace packages; expect breaking changes before release.
:::

## Prerequisites

- **Node.js:** v18 or higher (or a Workers/edge runtime).
- **Package Manager:** Yarn, NPM, or PNPM.
- **Database:** anything Drizzle supports (SQLite/libSQL, PostgreSQL,
  MySQL, Cloudflare D1, …). This page uses libSQL/SQLite.

## Install

```bash
npm install @honocube/api hono drizzle-orm zod @libsql/client
```

- `hono` (`>=4.0.0`) and `drizzle-orm` (`>=0.45.0`) are **peer
  dependencies** — your project's single copy runs.
- `zod` (`^4.0.0`) is an **optional peer**: validators use the
  [Standard Schema](https://standardschema.dev) protocol, so Zod,
  Valibot, or ArkType all work. Install `zod` because the example
  below uses it.
- `@libsql/client` is the example's database driver. Swap in your own
  Drizzle driver and matching `dialect` (`"sqlite"`, `"postgres"`,
  `"mysql"`, …).

Coming from 1.x? See the [migration guide](../guides/v2-migration.md).

## A runnable app

```typescript
// honocube-quickstart
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { createApp, createDrizzleAdapter } from "@honocube/api";

// 1. Database. ":memory:" keeps the demo self-contained; use
//    "file:./dev.db" or a Turso/libSQL URL to persist data.
const client = createClient({ url: process.env.DATABASE_URL ?? ":memory:" });
const db = drizzle(client);

// 2. Table. Honocube imposes no schema — you own the DDL/migrations.
export const posts = sqliteTable("posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  content: text("content"),
});
await client.execute(`
  CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    content TEXT
  )
`);

// 3. App. Declare your runtime: in-memory defaults (rate limit,
//    idempotency, event bus) are correct on one
//    long-lived process and throw at startup under "workers" /
//    "node-multi" unless you pass shared stores — see
//    "Fail-fast defaults" below. Forwarded headers are ignored
//    unless you set trustProxy: true behind a proxy that
//    overwrites x-forwarded-* headers.
const app = createApp({
  adapter: createDrizzleAdapter(db, { dialect: "sqlite" }),
  runtime: "node-single",
});

// 4. Resource. Access is fail-closed: with no roles/permissions/
//    authorize policy a resource denies everything, so the demo
//    opts in explicitly. WARNING: public: true means anyone can
//    read and write — demo only, never ship it on real data.
//    "aggregate" is an opt-in method; config alone mounts nothing.
const postsResource = app.defineResource({
  name: "posts",
  table: posts,
  public: true,
  methods: ["list", "detail", "create", "update", "delete", "aggregate"],
  aggregate: { enabled: true },
  validator: z.object({
    title: z.string().min(3),
    content: z.string().optional(),
  }),
});

// 5. API + docs. Docs are fail-closed too: public: true serves
//    /docs and /openapi.json to anyone (demo only); otherwise pass
//    docs.authorize. export default is the Workers shape; on Node,
//    serve it with @hono/node-server: serve({ fetch: api.fetch }).
const api = app.defineApi(
  { posts: postsResource },
  {
    docs: {
      public: true,
      path: "/docs",
      specPath: "/openapi.json",
      title: "My Application API",
      version: "1.0.0",
    },
  }
);

export default api;
```

Notes on the choices in that snippet — each one is deliberate:

- **You own the schema.** Honocube imposes no tables; the
  `CREATE TABLE` is yours to turn into a migration. For plugin
  packages that own tables, copy the per-dialect gist (Drizzle
  definition + SQL, side by side) from the
  [feature-tables guide](../guides/feature-tables.md) into your
  schema/migration — Honocube never creates tables for you.
- **Access is fail-closed.** A resource with no `roles`,
  `permissions`, or `authorize` policy denies every operation, and
  docs answer 403 — unless you explicitly opt out with
  `public: true`. That is a **demo-only** setting: anyone can read
  and write. Real apps wire auth (see
  [Multi-Tenancy & Access Control](../guides/multi-tenancy-and-rbac.md)).
- **`methods` opts routes in.** `list/detail/create/update/delete`
  mount by default; `aggregate` (and batch, transition, import,
  restore) mount only when named in `methods`. Config presence alone
  mounts nothing.
- **Declare `runtime`.** In-memory defaults (rate limit, idempotency,
  event bus) are correct on one long-lived process. Table-owning
  plugin stores are never implicit: you pass the store you mean
  (a memory store is a deliberate dev/test choice).
  Under `runtime: "workers"` or `"node-multi"` an *implicit*
  in-memory default throws at startup instead of silently splitting
  state per isolate/instance; pass shared stores, or explicitly opt
  out with `state: { memoryStores: "allow" }`. Undeclared runtime
  warns once per concern and keeps working.
- **`trustProxy` defaults to `false`.** Forwarded headers
  (`x-forwarded-host`, `x-forwarded-for`, …) are ignored until you
  declare a proxy that overwrites them — otherwise clients can spoof
  another tenant's host.
- **Naming series need a counter table.** Not used above; if you add
  `namingSeries`, create `honocube_naming_counter` (and seed it when
  upgrading an existing series) or allocation fails loudly. There is
  no silent scan fallback.
- **Realtime events are ids-only.** SSE subscribers get
  `{ type, resource, ids, … }` and refetch through list/detail
  policy, so field permissions hold for every subscriber.

Serve `api` with `@hono/node-server` on Node
(`serve({ fetch: api.fetch, port: 3000 })`), or `export default api`
on Workers. Then:

```bash
curl -X POST localhost:3000/posts -H 'content-type: application/json' \
  -d '{"title":"Hello","content":"First post"}'        # 201
curl localhost:3000/posts                              # 200
curl 'localhost:3000/posts/aggregate?metrics=count'    # 200
# interactive docs: http://localhost:3000/docs
```

## Folder Structure (Recommended)

Honocube doesn't enforce a folder structure; a common shape:

```text
src/
├── resources/
│   ├── users.ts
│   ├── posts.ts
│   └── index.ts
├── db/
│   └── schema.ts
└── index.ts (Entry point)
```

Next, [define your first resource](../core-concepts/resources.md).
Deploying for real? Start from the runnable examples —
[Cloudflare Workers + D1](../guides/deploy-cloudflare-workers-d1.md)
or [VPS with Node](../guides/deploy-vps-node.md) — which wire
API-key auth, guarded docs, migrations and idempotency the
deployable way (no `public: true`).
