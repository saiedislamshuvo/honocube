import { describe, it, expect, afterAll } from "vitest";
import {
  createSqliteIdempotencyStorage,
  declareSqliteIdempotencyTable,
} from "../../src/schema/sqlite.js";
import {
  createPostgresIdempotencyStorage,
  declarePostgresIdempotencyTable,
} from "../../src/schema/postgres.js";
import {
  createMysqlIdempotencyStorage,
  declareMysqlIdempotencyTable,
} from "../../src/schema/mysql.js";
import { kernelTableGists } from "../../src/schema/gists.js";
import {
  setupDialect,
  dialectLabel,
  type DialectHarness,
  type SimulatedStatement,
} from "../fixtures/dialect-harness.js";
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

/**
 * Idempotency storage dialect matrix (table-ports Phase 1).
 * sqlite live, postgresql live via pglite, d1 live via miniflare
 * (optional scratch drivers, skipped by name when absent), mysql
 * SIMULATED/SQL-generation only: statements are rendered and answered
 * by an in-memory packet handler implementing the documented MySQL
 * semantics for these statements — that verifies SQL generation,
 * duplicate-key handling shape, claim-token read-back and key
 * hashing, not a live MySQL server.
 */

const harnesses: DialectHarness[] = [];
afterAll(async () => {
  for (const harness of harnesses) await harness.cleanup();
});

async function gistSql(dialect: string): Promise<string> {
  const gist = kernelTableGists().find(
    (g) => g.feature === "idempotency" && g.dialect === dialect
  );
  if (!gist) throw new Error(`no idempotency gist for ${dialect}`);
  return gist.sql;
}

async function runScenario(store: any, advance: (ms: number) => void) {
  const base = { fingerprint: "fp1", createdAt: 1_000, expiresAt: 2_000 };
  // Fresh claim wins; concurrent claim loses with the live record.
  const first = await store.claim("k1", {
    ...base, status: "in_flight", claimToken: "tok1",
  });
  expect(first.acquired).toBe(true);
  const second = await store.claim("k1", {
    ...base, status: "in_flight", claimToken: "tok2",
  });
  expect(second.acquired).toBe(false);
  expect(second.existing?.claimToken).toBe("tok1");

  // Non-owner cannot complete or release.
  expect(
    await store.complete("k1", "tok2", {
      ...base, status: "completed",
      response: { status: 200, body: { ok: true } },
    })
  ).toBe(false);
  expect(await store.release("k1", "tok2")).toBe(false);

  // Owner completes with a 2xx; replay reads it back.
  expect(
    await store.complete("k1", "tok1", {
      ...base, status: "completed", expiresAt: 5_000,
      response: { status: 201, headers: { "x-a": "b" }, body: { id: 7 } },
    })
  ).toBe(true);
  const replay = await store.get("k1");
  expect(replay?.status).toBe("completed");
  expect(replay?.response?.status).toBe(201);
  expect(replay?.response?.body).toEqual({ id: 7 });
  expect(replay?.response?.headers).toEqual({ "x-a": "b" });

  // Completed record blocks reclaim until expiry, then reclaims.
  const blocked = await store.claim("k1", {
    fingerprint: "fp2", status: "in_flight", claimToken: "tok3",
    createdAt: 1_500, expiresAt: 2_500,
  });
  expect(blocked.acquired).toBe(false);
  advance(10_000); // now well past expiresAt 5_000 (clock starts 1_500)
  expect(await store.get("k1")).toBeNull();
  const reclaimed = await store.claim("k1", {
    fingerprint: "fp2", status: "in_flight", claimToken: "tok3",
    createdAt: 11_500, expiresAt: 12_500,
  });
  expect(reclaimed.acquired).toBe(true);

  // Non-2xx completion releases instead of caching.
  expect(
    await store.complete("k1", "tok3", {
      fingerprint: "fp2", status: "completed",
      createdAt: 11_500, expiresAt: 12_500,
      response: { status: 500, body: "boom" },
    })
  ).toBe(false);
  expect(await store.get("k1")).toBeNull();

  // cleanupExpired removes expired rows only.
  await store.set("old", {
    fingerprint: "fp", status: "completed",
    createdAt: 0, expiresAt: 10,
    response: { status: 200, body: null },
  }, 1_000);
  expect(await store.cleanupExpired()).toBe(1);
}

for (const dialect of ["sqlite", "postgresql", "d1"] as const) {
  describe(`idempotency storage — ${dialectLabel(dialect)}`, () => {
    it("runs the full claim/complete/reclaim scenario on the gist table", { timeout: 60_000 }, async (ctx) => {
      const harness = await setupDialect(dialect);
      if (!harness) {
        ctx.skip(`${dialectLabel(dialect)} driver not installed`);
        return;
      }
      harnesses.push(harness);
      await harness.execSql(await gistSql(dialect === "d1" ? "sqlite" : dialect));
      let clock = 1_500;
      const advance = (ms: number) => { clock += ms; };
      const now = () => clock;
      const store =
        dialect === "postgresql"
          ? createPostgresIdempotencyStorage({
              db: harness.db,
              table: declarePostgresIdempotencyTable(),
              now,
            })
          : dialect === "d1"
            ? createSqliteIdempotencyStorage(harness.client, {
                table: declareSqliteIdempotencyTable(),
                now,
              })
            : createSqliteIdempotencyStorage({
                db: harness.db,
                table: declareSqliteIdempotencyTable(),
                now,
              });
      await runScenario(store, advance);
    });
  });
}

describe("idempotency storage — renamed table via columns mapping (sqlite live)", () => {
  it("works against an existing table with different property/column names", async () => {
    const harness = await setupDialect("sqlite");
    harnesses.push(harness!);
    await harness!.execSql(`CREATE TABLE my_idem (
      idem_key TEXT PRIMARY KEY, fp TEXT NOT NULL, state TEXT NOT NULL,
      token TEXT, resp_status INTEGER, resp_headers TEXT, resp_body TEXT,
      made_at INTEGER NOT NULL, expiry INTEGER NOT NULL)`);
    const myTable = sqliteTable("my_idem", {
      idemKey: text("idem_key").primaryKey(),
      fp: text("fp").notNull(),
      state: text("state").notNull(),
      token: text("token"),
      respStatus: integer("resp_status"),
      respHeaders: text("resp_headers"),
      respBody: text("resp_body"),
      madeAt: integer("made_at").notNull(),
      expiry: integer("expiry").notNull(),
    });
    let clock = 1_500;
    const store = createSqliteIdempotencyStorage({
      db: harness!.db,
      table: myTable as any,
      columns: {
        key: "idemKey", fingerprint: "fp", status: "state",
        claimToken: "token", responseStatus: "respStatus",
        responseHeaders: "respHeaders", responseBody: "respBody",
        createdAt: "madeAt", expiresAt: "expiry",
      },
      now: () => clock,
    });
    await runScenario(store, (ms) => { clock += ms; });
  });

  it("fails fast when the mapped table is missing a column", async () => {
    const harness = await setupDialect("sqlite");
    harnesses.push(harness!);
    const bad = sqliteTable("bad", { key: text("key").primaryKey() });
    expect(() =>
      createSqliteIdempotencyStorage({ db: harness!.db, table: bad as any })
    ).toThrow(/missing required column/);
    expect(() =>
      createSqliteIdempotencyStorage(harness!.db, {
        columns: { key: "idemKey" },
      })
    ).toThrow(/requires the table object/);
  });
});

// ---------------------------------------------------------------------------
// MySQL simulated tier
// ---------------------------------------------------------------------------

interface MysqlRow {
  key: string; fingerprint: string; status: string;
  claim_token: string | null; response_status: number | null;
  response_headers: string | null; response_body: string | null;
  created_at: number; expires_at: number;
}

/**
 * In-memory packet handler implementing the documented MySQL semantics
 * for the adapter's statements. SIMULATED: verifies SQL generation +
 * packet handling + key hashing, not a live server.
 */
function simulatedMysql() {
  const rows = new Map<string, MysqlRow>();
  const handler = ({ sql, params }: SimulatedStatement) => {
    const text = sql.trim().toLowerCase();
    if (text.startsWith("insert into") && text.includes("on duplicate key update")) {
      const [key, fingerprint, status, claimToken, responseStatus,
        responseHeaders, responseBody, createdAt, expiresAt] = params as any[];
      const existing = rows.get(key);
      if (!existing) {
        rows.set(key, {
          key, fingerprint, status, claim_token: claimToken,
          response_status: responseStatus, response_headers: responseHeaders,
          response_body: responseBody, created_at: createdAt,
          expires_at: expiresAt,
        });
        return { affectedRows: 1, insertId: 0 };
      }
      if (text.includes("if(`expires_at`")) {
        // Conditional claim reclaim: update only when expired.
        const at = params[9] as number;
        if (existing.expires_at <= at) {
          Object.assign(existing, {
            fingerprint, status, claim_token: claimToken,
            response_status: responseStatus,
            response_headers: responseHeaders,
            response_body: responseBody, created_at: createdAt,
            expires_at: expiresAt,
          });
          return { affectedRows: 2, insertId: 0 };
        }
        return { affectedRows: 0, insertId: 0 };
      }
      Object.assign(existing, {
        fingerprint, status, claim_token: claimToken,
        response_status: responseStatus, response_headers: responseHeaders,
        response_body: responseBody, created_at: createdAt,
        expires_at: expiresAt,
      });
      return { affectedRows: 2, insertId: 0 };
    }
    if (text.startsWith("select `claim_token`")) {
      const row = rows.get(params[0] as string);
      return row ? [{ claim_token: row.claim_token }] : [];
    }
    if (text.startsWith("select")) {
      const [key, at] = params as [string, number];
      const row = rows.get(key);
      return row && row.expires_at > at ? [{ ...row }] : [];
    }
    if (text.startsWith("update")) {
      const [fingerprint, responseStatus, headers, body, createdAt,
        expiresAt, key, token, at] = params as any[];
      const row = rows.get(key);
      if (row && row.claim_token === token && row.status === "in_flight" && row.expires_at > at) {
        Object.assign(row, {
          fingerprint, status: "completed", response_status: responseStatus,
          response_headers: headers, response_body: body,
          created_at: createdAt, expires_at: expiresAt,
        });
        return { affectedRows: 1 };
      }
      return { affectedRows: 0 };
    }
    if (text.startsWith("delete")) {
      if (text.includes("claim_token")) {
        const [key, token] = params as [string, string];
        const row = rows.get(key);
        if (row && row.claim_token === token && row.status === "in_flight") {
          rows.delete(key);
          return { affectedRows: 1 };
        }
        return { affectedRows: 0 };
      }
      if (text.includes("expires_at")) {
        const at = params[0] as number;
        let n = 0;
        for (const [key, row] of rows) {
          if (row.expires_at <= at) { rows.delete(key); n++; }
        }
        return { affectedRows: n };
      }
      if (params.length === 1) {
        return { affectedRows: rows.delete(params[0] as string) ? 1 : 0 };
      }
      const n = rows.size;
      rows.clear();
      return { affectedRows: n };
    }
    throw new Error(`simulated mysql: unhandled statement: ${sql}`);
  };
  return { rows, handler };
}

describe("idempotency storage — mysql (SIMULATED, SQL-generation only)", () => {
  it("runs the full scenario against simulated packets", async () => {
    const sim = simulatedMysql();
    const harness = await setupDialect("mysql", { mysqlHandler: sim.handler });
    harnesses.push(harness!);
    let clock = 1_500;
    const store = createMysqlIdempotencyStorage({
      db: harness!.db,
      table: declareMysqlIdempotencyTable(),
      now: () => clock,
    });
    await runScenario(store, (ms) => { clock += ms; });

    const statements = (harness!.client as any).statements as SimulatedStatement[];
    const claimSql = statements.find((s) =>
      s.sql.toLowerCase().includes("on duplicate key update")
    )!;
    expect(claimSql.sql).toContain("if(`expires_at` <= ?, values(`fingerprint`), `fingerprint`)");
    expect(claimSql.sql).not.toMatch(/returning/i);
  });

  it("hashes keys longer than varchar(191), stores short keys verbatim", async () => {
    const sim = simulatedMysql();
    const harness = await setupDialect("mysql", { mysqlHandler: sim.handler });
    harnesses.push(harness!);
    const store = createMysqlIdempotencyStorage(harness!.db, { now: () => 1_500 });
    const longKey = `tenant:actor:${"x".repeat(300)}`;
    const claim = await store.claim(longKey, {
      fingerprint: "fp", status: "in_flight", claimToken: "tok",
      createdAt: 1_000, expiresAt: 2_000,
    });
    expect(claim.acquired).toBe(true);
    const storedKeys = [...sim.rows.keys()];
    expect(storedKeys).toHaveLength(1);
    expect(storedKeys[0]).toMatch(/^honocube-sha256:[0-9a-f]{64}$/);
    expect(storedKeys[0].length).toBeLessThanOrEqual(191);
    // Same long key resolves to the same stored row.
    expect((await store.get(longKey))?.claimToken).toBe("tok");
    // Reserved-prefix keys are hashed too (disjoint namespaces).
    await store.claim("honocube-sha256:deadbeef", {
      fingerprint: "fp", status: "in_flight", claimToken: "tok2",
      createdAt: 1_000, expiresAt: 2_000,
    });
    expect(sim.rows.has("honocube-sha256:deadbeef")).toBe(false);
    // Short keys verbatim.
    await store.claim("short", {
      fingerprint: "fp", status: "in_flight", claimToken: "tok3",
      createdAt: 1_000, expiresAt: 2_000,
    });
    expect(sim.rows.has("short")).toBe(true);
  });
});
