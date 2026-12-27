#!/usr/bin/env node
/**
 * Honocube benchmark / load proof (Saied, 2026-12-27).
 *
 * Seeds a resource, then fires concurrent HTTP-shaped requests
 * (list, filtered list, aggregate, create, batch-create) through
 * the real resource router and reports p50/p95/max + error count
 * per operation. Numbers are this machine, this seed: a regression
 * tripwire, not a marketing claim.
 *
 * Usage:
 *   node scripts/benchmark.mjs [--db sqlite|postgres|mysql]
 *     [--rows 10000] [--concurrency 20] [--requests 200]
 * Requires a built dist (`npm run build` in packages/api).
 *
 * Dialects:
 * - sqlite (default): libSQL in-memory, repo dependency.
 * - postgres: PGlite (real PostgreSQL in WASM, single connection —
 *   concurrency serializes at the engine, so read the numbers as
 *   per-request cost, not parallel throughput) when the optional
 *   `@electric-sql/pglite` package is installed, or a real server
 *   via HONOCUBE_PG_URL + the optional `pg` package.
 * - mysql: a real server via HONOCUBE_MYSQL_URL + the optional
 *   `mysql2` package (pooled, one connection per worker).
 * Optional drivers are deliberately NOT repo dependencies (same
 * policy as the dialect-conformance suite): install them in a
 * scratch environment. Pooling recipes are in
 * packages/api/README.md ("Benchmarks & pooling").
 */
import { z } from "zod";
import { createApp, createDrizzleAdapter } from "../dist/index.js";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, arg, i, all) => {
    if (arg.startsWith("--")) acc.push([arg.slice(2), all[i + 1]]);
    return acc;
  }, [])
);
const DB = (args.db ?? "sqlite").toLowerCase();
const ROWS = Number(args.rows ?? 10000);
const CONCURRENCY = Number(args.concurrency ?? 20);
const REQUESTS = Number(args.requests ?? 200);

async function loadOptional(specifier, what) {
  try {
    return await import(specifier);
  } catch {
    throw new Error(
      `--db ${DB} needs the optional ${what} package ("${specifier}"), ` +
        `which is not a repo dependency. Install it in a scratch ` +
        `environment and re-run.`
    );
  }
}

/** Per-dialect table + db + raw exec, one shape for the ops below. */
async function setup() {
  if (DB === "sqlite") {
    const { createClient } = await import("@libsql/client");
    const { drizzle } = await import("drizzle-orm/libsql");
    const { sqliteTable, integer, text } = await import(
      "drizzle-orm/sqlite-core"
    );
    const items = sqliteTable("bench_items", {
      id: integer("id").primaryKey({ autoIncrement: true }),
      title: text("title").notNull(),
      status: text("status").default("active"),
      price: integer("price").default(0),
      tenantId: text("tenant_id"),
      deletedAt: text("deleted_at"),
      createdAt: text("created_at"),
      updatedAt: text("updated_at"),
    });
    const client = createClient({ url: ":memory:" });
    const exec = (sqlText) => client.execute(sqlText);
    await exec(
      `CREATE TABLE bench_items (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, status TEXT DEFAULT 'active', price INTEGER DEFAULT 0, tenant_id TEXT, deleted_at TEXT, created_at TEXT, updated_at TEXT)`
    );
    await exec(
      `CREATE INDEX bench_items_status_price ON bench_items (status, price)`
    );
    return {
      items,
      exec,
      adapter: createDrizzleAdapter(drizzle(client, { schema: { items } }), {
        dialect: "sqlite",
        schema: { items },
      }),
      label: "sqlite (libSQL in-memory)",
      cleanup: async () => client.close(),
    };
  }
  if (DB === "postgres" || DB === "postgresql") {
    const { pgTable, serial, integer, text, timestamp } = await import(
      "drizzle-orm/pg-core"
    );
    const items = pgTable("bench_items", {
      id: serial("id").primaryKey(),
      title: text("title").notNull(),
      status: text("status").default("active"),
      price: integer("price").default(0),
      tenantId: text("tenant_id"),
      deletedAt: timestamp("deleted_at"),
      createdAt: timestamp("created_at"),
      updatedAt: timestamp("updated_at"),
    });
    const ddl = [
      `DROP TABLE IF EXISTS bench_items`,
      `CREATE TABLE bench_items (id serial PRIMARY KEY, title text NOT NULL, status text DEFAULT 'active', price integer DEFAULT 0, tenant_id text, deleted_at timestamp, created_at timestamp, updated_at timestamp)`,
      `CREATE INDEX bench_items_status_price ON bench_items (status, price)`,
    ];
    if (process.env.HONOCUBE_PG_URL) {
      const pg = await loadOptional("pg", "node-postgres driver");
      const { drizzle } = await import("drizzle-orm/node-postgres");
      const pool = new pg.Pool({
        connectionString: process.env.HONOCUBE_PG_URL,
        max: CONCURRENCY,
      });
      const exec = (sqlText) => pool.query(sqlText);
      for (const statement of ddl) await exec(statement);
      return {
        items,
        exec,
        adapter: createDrizzleAdapter(drizzle(pool, { schema: { items } }), {
          dialect: "postgresql",
          schema: { items },
        }),
        label: "postgres (HONOCUBE_PG_URL pool)",
        cleanup: async () => pool.end(),
      };
    }
    const { PGlite } = await loadOptional(
      "@electric-sql/pglite",
      "PGlite (real PostgreSQL in WASM)"
    );
    const { drizzle } = await import("drizzle-orm/pglite");
    const client = new PGlite();
    const exec = (sqlText) => client.exec(sqlText);
    for (const statement of ddl) await exec(statement);
    return {
      items,
      exec,
      adapter: createDrizzleAdapter(drizzle(client, { schema: { items } }), {
        dialect: "postgresql",
        schema: { items },
      }),
      label: "postgres (PGlite WASM, single connection)",
      cleanup: async () => client.close(),
    };
  }
  if (DB === "mysql") {
    const url = process.env.HONOCUBE_MYSQL_URL;
    if (!url) {
      throw new Error(
        "--db mysql requires HONOCUBE_MYSQL_URL (e.g. from a scratch " +
          "mysql-memory-server) and the optional mysql2 package."
      );
    }
    const mysql = await loadOptional("mysql2/promise", "mysql2 driver");
    const { drizzle } = await import("drizzle-orm/mysql2");
    const { mysqlTable, int, varchar, datetime } = await import(
      "drizzle-orm/mysql-core"
    );
    const items = mysqlTable("bench_items", {
      id: int("id").primaryKey().autoincrement(),
      title: varchar("title", { length: 191 }).notNull(),
      status: varchar("status", { length: 64 }).default("active"),
      price: int("price").default(0),
      tenantId: varchar("tenant_id", { length: 64 }),
      deletedAt: datetime("deleted_at", { fsp: 3 }),
      createdAt: datetime("created_at", { fsp: 3 }),
      updatedAt: datetime("updated_at", { fsp: 3 }),
    });
    const pool = mysql.createPool({
      uri: url,
      connectionLimit: CONCURRENCY,
    });
    const exec = (sqlText) => pool.query(sqlText);
    await exec(`DROP TABLE IF EXISTS bench_items`);
    await exec(
      `CREATE TABLE bench_items (id INT AUTO_INCREMENT PRIMARY KEY, title VARCHAR(191) NOT NULL, status VARCHAR(64) DEFAULT 'active', price INT DEFAULT 0, tenant_id VARCHAR(64), deleted_at DATETIME(3), created_at DATETIME(3), updated_at DATETIME(3), INDEX bench_items_status_price (status, price)) ENGINE=InnoDB`
    );
    return {
      items,
      exec,
      adapter: createDrizzleAdapter(
        drizzle(pool, { schema: { items }, mode: "default" }),
        {
          dialect: "mysql",
          schema: { items },
        }
      ),
      label: "mysql (HONOCUBE_MYSQL_URL pool)",
      cleanup: async () => pool.end(),
    };
  }
  throw new Error(`Unknown --db "${DB}": expected sqlite, postgres or mysql.`);
}

const { items, exec, adapter, label, cleanup } = await setup();
const { defineResource } = createApp({ adapter, runtime: "node-single" });
const resource = defineResource({
  public: true,
  name: "items",
  table: items,
  methods: ["list", "create", "batch-create", "aggregate"],
  filter: { allow: ["status", "price"] },
  validator: z.object({
    title: z.string(),
    status: z.string().optional(),
    price: z.number().optional(),
  }),
});

console.log(`db: ${label}`);
console.log(`seeding ${ROWS} rows…`);
const seedStart = performance.now();
for (let i = 0; i < ROWS; i += 500) {
  const values = [];
  for (let j = i; j < Math.min(i + 500, ROWS); j++) {
    values.push(`('Item ${j}', '${j % 3 === 0 ? "archived" : "active"}', ${j % 1000})`);
  }
  await exec(`INSERT INTO bench_items (title, status, price) VALUES ${values.join(",")}`);
}
console.log(`seeded in ${Math.round(performance.now() - seedStart)}ms`);

function stats(durations, errors) {
  const sorted = [...durations].sort((a, b) => a - b);
  const pick = (q) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] * 100) / 100;
  return {
    requests: durations.length,
    errors,
    p50Ms: pick(0.5),
    p95Ms: pick(0.95),
    maxMs: Math.round(sorted[sorted.length - 1] * 100) / 100,
    rps: Math.round(durations.length / (durations.reduce((a, b) => a + b, 0) / 1000 / CONCURRENCY)),
  };
}

async function run(name, makeRequest) {
  const durations = [];
  let errors = 0;
  let next = 0;
  const worker = async () => {
    while (next < REQUESTS) {
      next++;
      const started = performance.now();
      try {
        const res = await makeRequest();
        if (res.status >= 400) errors++;
        await res.text();
      } catch {
        errors++;
      }
      durations.push(performance.now() - started);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const result = stats(durations, errors);
  console.log(`${name.padEnd(22)} p50 ${result.p50Ms}ms  p95 ${result.p95Ms}ms  max ${result.maxMs}ms  ~${result.rps} rps  errors ${errors}/${REQUESTS}`);
  return result;
}

const results = {
  db: label,
  rows: ROWS,
  concurrency: CONCURRENCY,
  requestsPerOperation: REQUESTS,
  list: await run("list", () => resource.request("/?limit=20")),
  filteredList: await run("filtered list", () => resource.request("/?status=active&price__gte=500&limit=20")),
  aggregate: await run("aggregate", () => resource.request("/aggregate?status=active&metrics=count,sum:price&groupBy=status")),
  create: await run("create", () =>
    resource.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Bench create", status: "active", price: 42 }),
    })
  ),
  batchCreate: await run("batch-create x10", () =>
    resource.request("/batch-create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: Array.from({ length: 10 }, (_, i) => ({ title: `Batch ${i}`, status: "active", price: i })),
      }),
    })
  ),
};

console.log(JSON.stringify(results, null, 2));
await cleanup();
if (Object.values(results).some((r) => r && typeof r === "object" && r.errors > 0)) {
  process.exitCode = 1;
}
