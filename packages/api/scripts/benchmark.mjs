#!/usr/bin/env node
/**
 * Honocube benchmark / load proof (Saied, 2026-12-27).
 *
 * Seeds a resource, then fires concurrent HTTP-shaped requests
 * (list, filtered list, create, batch-create) through the real
 * resource router and reports p50/p95/max + error count per
 * operation. SQLite (libsql in-memory) by default — the same script
 * shape works against Postgres/MySQL by swapping the adapter;
 * pooling recipes are in packages/api/README.md ("Benchmarks &
 * pooling"). Numbers are this machine, this seed: a regression
 * tripwire, not a marketing claim.
 *
 * Usage: node scripts/benchmark.mjs [--rows 10000] [--concurrency 20] [--requests 200]
 * Requires a built dist (`npm run build` in packages/api).
 */
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { sqliteTable, integer, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { createApp, createDrizzleAdapter } from "../dist/index.js";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, arg, i, all) => {
    if (arg.startsWith("--")) acc.push([arg.slice(2), all[i + 1]]);
    return acc;
  }, [])
);
const ROWS = Number(args.rows ?? 10000);
const CONCURRENCY = Number(args.concurrency ?? 20);
const REQUESTS = Number(args.requests ?? 200);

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
const db = drizzle(client, { schema: { items } });
await client.execute(
  `CREATE TABLE bench_items (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, status TEXT DEFAULT 'active', price INTEGER DEFAULT 0, tenant_id TEXT, deleted_at TEXT, created_at TEXT, updated_at TEXT)`
);
await client.execute(`CREATE INDEX bench_items_status_price ON bench_items (status, price)`);

const adapter = createDrizzleAdapter(db, { dialect: "sqlite", schema: { items } });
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

console.log(`seeding ${ROWS} rows…`);
const seedStart = performance.now();
for (let i = 0; i < ROWS; i += 500) {
  const values = [];
  for (let j = i; j < Math.min(i + 500, ROWS); j++) {
    values.push(`('Item ${j}', '${j % 3 === 0 ? "archived" : "active"}', ${j % 1000})`);
  }
  await client.execute(`INSERT INTO bench_items (title, status, price) VALUES ${values.join(",")}`);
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
if (Object.values(results).some((r) => r && typeof r === "object" && r.errors > 0)) {
  process.exitCode = 1;
}
