import { readFileSync, readdirSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDb } from "./db.js";

/**
 * Applies migrations/*.sql in filename order. Deliberately tiny:
 * each file runs once, tracked in `_example_migrations`. For a real
 * project use your migration tool of choice (drizzle-kit, etc.) —
 * Honocube owns no schema and ships no migration runner.
 *
 * Usage: DATABASE_URL=file:./data/app.db yarn migrate
 * (In this monorepo, run the compiled output or your TS runner;
 * see README.)
 */
const databaseUrl = process.env.DATABASE_URL ?? "file:./data/app.db";

if (databaseUrl.startsWith("file:")) {
  const file = databaseUrl.slice("file:".length);
  mkdirSync(dirname(file), { recursive: true });
}

const { client } = createDb(databaseUrl);
const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "../migrations");

await client.execute(
  "CREATE TABLE IF NOT EXISTS _example_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)"
);
const applied = new Set(
  (await client.execute("SELECT name FROM _example_migrations")).rows.map((r) =>
    String(r.name)
  )
);

for (const name of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
  if (applied.has(name)) {
    console.log(`skip ${name} (already applied)`);
    continue;
  }
  const sql = readFileSync(join(migrationsDir, name), "utf8");
  await client.executeMultiple(sql);
  await client.execute({
    sql: "INSERT INTO _example_migrations (name, applied_at) VALUES (?, ?)",
    args: [name, Date.now()],
  });
  console.log(`applied ${name}`);
}
console.log("migrations up to date");
