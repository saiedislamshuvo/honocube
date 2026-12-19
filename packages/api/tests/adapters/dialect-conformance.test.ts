import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/core/factory.js";
import { createDrizzleAdapter } from "../../src/adapters/drizzle.js";

/**
 * Live dialect conformance suite — parametrized by HONOCUBE_DIALECT
 * (sqlite | postgresql | mysql | d1), skipped by default so the
 * normal suite needs no servers or extra drivers.
 *
 *   HONOCUBE_DIALECT=sqlite vitest run tests/adapters/dialect-conformance.test.ts
 *   HONOCUBE_DIALECT=postgresql ...   # @electric-sql/pglite if installed,
 *                                     # else HONOCUBE_PG_URL + pg package
 *   HONOCUBE_DIALECT=mysql HONOCUBE_MYSQL_URL=mysql://... ...
 *   HONOCUBE_DIALECT=d1 ...           # miniflare package
 *
 * Optional driver packages are loaded dynamically and are NOT repo
 * dependencies; install them in a scratch environment. When the
 * dialect is requested but its driver is missing the suite fails
 * loudly with instructions instead of silently skipping.
 * The same scenarios run on every dialect: date-mode timestamp
 * stamps, case-insensitive search, cursor pages over NULL sort
 * values, OCC with string versions, no-op update, aggregate
 * precision/ISO week bucket, findMany limit/offset, soft
 * delete/restore.
 */
const dialect = process.env.HONOCUBE_DIALECT;

async function loadOptional(specifier: string, hint: string): Promise<any> {
  try {
    return await import(/* @vite-ignore */ specifier);
  } catch {
    throw new Error(
      `HONOCUBE_DIALECT=${dialect} requires the "${specifier}" package (${hint}). ` +
      `Install it in a scratch environment; it is deliberately not a repo dependency.`
    );
  }
}

interface Harness {
  adapter: any;
  table: any;
  appOptions?: any;
  cleanup?: () => Promise<void>;
}

async function setupSqlite(): Promise<Harness> {
  const { createClient } = await import("@libsql/client");
  const { drizzle } = await import("drizzle-orm/libsql");
  const { sqliteTable, integer, text } = await import("drizzle-orm/sqlite-core");
  const client = createClient({ url: ":memory:" });
  await client.execute(`CREATE TABLE items (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, score INTEGER,
    amount TEXT, version INTEGER DEFAULT 1,
    created_at TEXT, updated_at TEXT, deleted_at TEXT)`);
  const db = drizzle(client);
  const table = sqliteTable("items", {
    id: integer("id").primaryKey({ autoIncrement: true }), name: text("name").notNull(),
    score: integer("score"), amount: text("amount"), version: integer("version").default(1),
    createdAt: text("created_at"), updatedAt: text("updated_at"), deletedAt: text("deleted_at"),
  });
  return { adapter: createDrizzleAdapter(db, { dialect: "sqlite" }), table };
}

async function setupPostgres(): Promise<Harness> {
  const { pgTable, serial, text, integer, timestamp, bigint, numeric } =
    await import("drizzle-orm/pg-core");
  const table = pgTable("items", {
    id: serial("id").primaryKey(), name: text("name").notNull(), score: integer("score"),
    amount: numeric("amount", { precision: 12, scale: 2 }),
    version: bigint("version", { mode: "bigint" }).default(1n),
    createdAt: timestamp("created_at"), updatedAt: timestamp("updated_at"),
    deletedAt: timestamp("deleted_at"),
  });
  const ddl = `CREATE TABLE items (
    id serial PRIMARY KEY, name text NOT NULL, score integer,
    amount numeric(12,2), version bigint DEFAULT 1,
    created_at timestamp, updated_at timestamp, deleted_at timestamp)`;
  if (process.env.HONOCUBE_PG_URL) {
    const pg = await loadOptional("pg", "node-postgres driver");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const pool = new pg.Pool({ connectionString: process.env.HONOCUBE_PG_URL });
    await pool.query(`DROP TABLE IF EXISTS items`);
    await pool.query(ddl);
    const db = drizzle(pool);
    return {
      adapter: createDrizzleAdapter(db, { dialect: "postgresql" }), table,
      cleanup: async () => { await pool.end(); },
    };
  }
  const { PGlite } = await loadOptional("@electric-sql/pglite", "real PostgreSQL in WASM");
  const { drizzle } = await import("drizzle-orm/pglite" as any);
  const client = new PGlite();
  await client.exec(ddl);
  const db = drizzle(client);
  return {
    adapter: createDrizzleAdapter(db, { dialect: "postgresql" }), table,
    cleanup: async () => { await client.close(); },
  };
}

async function setupMysql(): Promise<Harness> {
  const url = process.env.HONOCUBE_MYSQL_URL;
  if (!url) {
    throw new Error(
      "HONOCUBE_DIALECT=mysql requires HONOCUBE_MYSQL_URL (e.g. from a scratch " +
      "mysql-memory-server) and the mysql2 package."
    );
  }
  const mysql = await loadOptional("mysql2/promise", "mysql2 driver");
  const { drizzle } = await import("drizzle-orm/mysql2");
  const { mysqlTable, int, varchar, datetime, bigint, decimal } =
    await import("drizzle-orm/mysql-core");
  const conn = await mysql.createConnection(url);
  await conn.execute(`DROP TABLE IF EXISTS items`);
  await conn.execute(`CREATE TABLE items (
    id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(64) NOT NULL, score INT NULL,
    amount DECIMAL(12,2), version BIGINT DEFAULT 1,
    created_at DATETIME NULL, updated_at DATETIME NULL, deleted_at DATETIME NULL,
    FULLTEXT INDEX ft_name (name)) ENGINE=InnoDB`);
  const db = drizzle(conn);
  const table = mysqlTable("items", {
    id: int("id").primaryKey().autoincrement(), name: varchar("name", { length: 64 }).notNull(),
    score: int("score"), amount: decimal("amount", { precision: 12, scale: 2 }),
    version: bigint("version", { mode: "bigint" }).default(1n),
    createdAt: datetime("created_at"), updatedAt: datetime("updated_at"),
    deletedAt: datetime("deleted_at"),
  });
  return {
    adapter: createDrizzleAdapter(db, { dialect: "mysql" }), table,
    cleanup: async () => { await conn.end(); },
  };
}

async function setupD1(): Promise<Harness> {
  const { Miniflare } = await loadOptional("miniflare", "local D1 simulation");
  const { drizzle } = await import("drizzle-orm/d1");
  const { sqliteTable, integer, text } = await import("drizzle-orm/sqlite-core");
  const mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok') } }",
    d1Databases: ["DB"],
  });
  const d1 = await mf.getD1Database("DB");
  await d1.prepare(
    "CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, " +
    "score INTEGER, amount TEXT, version INTEGER DEFAULT 1, " +
    "created_at TEXT, updated_at TEXT, deleted_at TEXT)"
  ).run();
  await d1.prepare(
    "CREATE TABLE honocube_write_guard (id TEXT PRIMARY KEY, ok INTEGER NOT NULL CHECK (ok = 1))"
  ).run();
  const db = drizzle(d1);
  const table = sqliteTable("items", {
    id: integer("id").primaryKey({ autoIncrement: true }), name: text("name").notNull(),
    score: integer("score"), amount: text("amount"), version: integer("version").default(1),
    createdAt: text("created_at"), updatedAt: text("updated_at"), deletedAt: text("deleted_at"),
  });
  return {
    adapter: createDrizzleAdapter(db, { dialect: "sqlite", driver: "d1" }), table,
    appOptions: { atomicity: { writeGuard: true } },
    cleanup: async () => { await mf.dispose(); },
  };
}

describe.skipIf(!dialect)(`dialect conformance (${dialect})`, () => {
  let harness: Harness;
  let resource: any;
  const ids: any[] = [];

  const call = async (path: string, body?: any, method = "POST") => {
    const res = await resource.request(path, {
      method, headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return [res.status, await res.json().catch(() => ({}))] as const;
  };

  beforeAll(async () => {
    harness =
      dialect === "sqlite" ? await setupSqlite()
      : dialect === "postgresql" ? await setupPostgres()
      : dialect === "mysql" ? await setupMysql()
      : dialect === "d1" ? await setupD1()
      : (() => { throw new Error(`Unknown HONOCUBE_DIALECT "${dialect}"`); })();
    const app = createApp({ adapter: harness.adapter, ...(harness.appOptions ?? {}) });
    resource = app.defineResource({ public: true, name: "items",
      table: harness.table,
      validator: z.object({
        name: z.string(), score: z.number().nullable().optional(),
        amount: z.string().optional(), version: z.any().optional(),
      }),
      timestamps: true, softDelete: "deletedAt", versionControl: true,
      search: { fields: ["name"], strategy: "like" },
      pagination: { type: "both", defaultLimit: 2 },
      aggregate: {},
      methods: ["list", "detail", "create", "update", "delete", "restore", "aggregate"],
    } as any);
  }, 120_000);

  afterAll(async () => { await harness?.cleanup?.(); });

  it("creates with column-aware timestamp stamps", async () => {
    const seeds = [
      { name: "Alpha Widget", score: 10, amount: "1.50", version: 1 },
      { name: "beta widget", score: null, amount: "2.25", version: 1 },
      { name: "Gamma", score: 20, amount: "3.00", version: 1 },
      { name: "delta", score: null, amount: "4.00", version: 1 },
      { name: "Epsilon", score: 30, amount: "5.00", version: 1 },
    ];
    for (const seed of seeds) {
      const [status, body] = await call("/", seed);
      expect(status, JSON.stringify(body)).toBe(201);
      expect(body.data.createdAt).toContain("T");
      ids.push(body.data.id);
    }
  });

  it("search is case-insensitive", async () => {
    const res = await resource.request("/?q=WIDGET&limit=10");
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data).toHaveLength(2);
  });

  it("cursor pages include NULL sort rows both directions", async () => {
    const collect = async (order: string) => {
      const got: any[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 10; page++) {
        const res = await resource.request(
          `/?limit=2&sort=score&order=${order}${cursor ? `&after=${cursor}` : ""}`);
        const body = await res.json();
        expect(res.status).toBe(200);
        got.push(...body.data.map((r: any) => r.id));
        cursor = body.meta.nextCursor;
        if (!cursor) break;
      }
      return got.map(String);
    };
    expect(await collect("asc")).toEqual([ids[0], ids[2], ids[4], ids[1], ids[3]].map(String));
    expect(await collect("desc")).toEqual([ids[3], ids[1], ids[4], ids[2], ids[0]].map(String));
  });

  it("OCC string version updates; stale refused; no-op not false-409", async () => {
    const [status, body] = await call(`/${ids[0]}`, { name: "Alpha Widget", version: "1" }, "PATCH");
    expect(status, JSON.stringify(body)).toBe(200);
    expect(String(body.data.version)).toBe("2");
    const [stale] = await call(`/${ids[0]}`, { name: "Alpha Widget", version: "1" }, "PATCH");
    expect([409, 412]).toContain(stale);
    const [, cur] = await call(`/${ids[2]}`, undefined, "GET");
    const [noopStatus, noopBody] = await call(
      `/${ids[2]}`, { name: "Gamma", score: 20, version: cur.data.version }, "PATCH");
    expect(noopStatus, JSON.stringify(noopBody)).toBe(200);
  });

  it("aggregate precision, ISO max date, ISO week bucket", async () => {
    const res = await resource.request("/aggregate?metrics=count,sum:amount,max:createdAt");
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(String(body.data.sum_amount)).toBe("15.75");
    expect(body.data.max_createdAt).toContain("T");
    const res2 = await resource.request("/aggregate?metrics=count&groupBy=createdAt:week");
    const body2 = await res2.json();
    expect(res2.status).toBe(200);
    expect(body2.data[0].period).toMatch(/^\d{4}-W\d{2}$/);
  });

  it("findMany limit 0 and offset without limit", async () => {
    expect(await harness.adapter.findMany(harness.table, { limit: 0 })).toEqual([]);
    const off = await harness.adapter.findMany(harness.table, {
      offset: 4, orderBy: { field: "id", direction: "asc" },
    });
    expect(off).toHaveLength(1);
  });

  it("soft delete and restore", async () => {
    const [delStatus] = await call(`/${ids[4]}`, undefined, "DELETE");
    expect(delStatus).toBeLessThan(300);
    const [resStatus, body] = await call(`/${ids[4]}/restore`, {});
    expect(resStatus, JSON.stringify(body)).toBeLessThan(300);
  });
});
