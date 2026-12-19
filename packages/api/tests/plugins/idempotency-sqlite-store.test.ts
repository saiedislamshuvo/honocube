import { describe, it, expect } from "vitest";
import { z } from "zod";
import { getTableName, getTableColumns } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import {
  createApp,
  createSqliteIdempotencyStorage,
  declareSqliteIdempotencyTable,
  isMemoryStore,
  ApiError,
} from "../../src/index.js";
import type { IdempotencyRecord } from "../../src/index.js";
import { createTestDb, posts } from "../fixtures/db.js";

// Shipped SQLite/D1 idempotency storage: atomic claim over one shared
// table. Verified live against SQLite/libSQL through the Honocube
// adapter and the Drizzle db; the D1-shaped prepare/bind executor is
// exercised against a fake over libSQL — no live D1 claim.

const DDL = (table: string) => `
  CREATE TABLE ${table} (
    key TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    status TEXT NOT NULL,
    claim_token TEXT,
    response_status INTEGER,
    response_headers TEXT,
    response_body TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX ${table}_expires_at_idx ON ${table} (expires_at);
`;

async function setup(table = "honocube_idempotency") {
  const { adapter, client, db } = await createTestDb();
  await client.executeMultiple(DDL(table));
  let clock = 1_700_000_000_000;
  const options = table === "honocube_idempotency"
    ? { now: () => clock }
    : { table, now: () => clock };
  return {
    adapter,
    client,
    db,
    store: createSqliteIdempotencyStorage(adapter, options),
    second: createSqliteIdempotencyStorage(adapter, options),
    now: () => clock,
    advance: (ms: number) => { clock += ms; },
  };
}

const claimRecord = (
  token: string,
  createdAt: number,
  expiresAt: number,
  fingerprint = "fp-1"
): IdempotencyRecord => ({
  status: "in_flight",
  fingerprint,
  claimToken: token,
  createdAt,
  expiresAt,
});

const completedRecord = (
  token: string,
  createdAt: number,
  expiresAt: number,
  body: unknown = { ok: true },
  status = 201
): IdempotencyRecord => ({
  status: "completed",
  fingerprint: "fp-1",
  claimToken: token,
  response: { status, headers: { "x-test": "yes" }, body },
  createdAt,
  expiresAt,
});

describe("sqlite idempotency storage (shipped shared store)", () => {
  it("two instances racing one key: exactly one claim wins", async () => {
    const { store, second, now } = await setup();
    const stores = [store, second, store, second, store, second, store, second];
    const results = await Promise.all(
      stores.map((s, i) => s.claim("race-key", claimRecord(`tok-${i}`, now(), now() + 60_000)))
    );
    const winners = results.filter((r) => r.acquired);
    expect(winners).toHaveLength(1);
    const winnerToken = (await store.get("race-key"))?.claimToken;
    expect(winnerToken).toBeTruthy();
    for (const loser of results.filter((r) => !r.acquired)) {
      expect(loser.existing?.status).toBe("in_flight");
      expect(loser.existing?.claimToken).toBe(winnerToken);
      expect(loser.existing?.fingerprint).toBe("fp-1");
    }
  });

  it("expired in-flight lease is reclaimable; stale owner cannot complete or release", async () => {
    const { store, second, now, advance } = await setup();
    expect((await store.claim("k", claimRecord("tok-a", now(), now() + 1_000))).acquired).toBe(true);

    // Live lease: no reclaim.
    expect((await second.claim("k", claimRecord("tok-b", now(), now() + 1_000))).acquired).toBe(false);

    advance(1_001);
    expect(await store.get("k")).toBeNull(); // expired rows are hidden
    expect((await second.claim("k", claimRecord("tok-b", now(), now() + 60_000))).acquired).toBe(true);

    // Stale owner A can neither complete over nor delete B's claim.
    expect(await store.complete("k", "tok-a", completedRecord("tok-a", now(), now() + 60_000))).toBe(false);
    expect(await store.release("k", "tok-a")).toBe(false);
    const held = await store.get("k");
    expect(held?.status).toBe("in_flight");
    expect(held?.claimToken).toBe("tok-b");

    expect(await second.complete("k", "tok-b", completedRecord("tok-b", now(), now() + 60_000))).toBe(true);
    const done = await store.get("k");
    expect(done?.status).toBe("completed");
    expect(done?.response).toEqual({ status: 201, headers: { "x-test": "yes" }, body: { ok: true } });
    // A completed replay record is never released, even by its owner.
    expect(await second.release("k", "tok-b")).toBe(false);
    expect((await store.get("k"))?.status).toBe("completed");
  });

  it("expired completed record is reclaimable; live completed record is returned as existing", async () => {
    const { store, second, now, advance } = await setup();
    await store.claim("k", claimRecord("tok-a", now(), now() + 1_000));
    await store.complete("k", "tok-a", completedRecord("tok-a", now(), now() + 5_000, { id: 7 }));

    const replay = await second.claim("k", claimRecord("tok-b", now(), now() + 1_000));
    expect(replay.acquired).toBe(false);
    expect(replay.existing?.status).toBe("completed");
    expect(replay.existing?.response?.body).toEqual({ id: 7 });

    advance(5_001);
    expect(await store.get("k")).toBeNull();
    const reclaimed = await second.claim("k", claimRecord("tok-b", now(), now() + 1_000, "fp-2"));
    expect(reclaimed.acquired).toBe(true);
    expect((await store.get("k"))?.fingerprint).toBe("fp-2");
    expect((await store.get("k"))?.response).toBeUndefined();
  });

  it("complete caches 2xx only: non-2xx releases the claim for retry", async () => {
    const { store, now } = await setup();
    await store.claim("k", claimRecord("tok-a", now(), now() + 60_000));
    // Wrong owner cannot complete even with a 2xx.
    expect(await store.complete("k", "tok-x", completedRecord("tok-x", now(), now() + 60_000))).toBe(false);
    expect((await store.get("k"))?.status).toBe("in_flight");

    expect(await store.complete("k", "tok-a", completedRecord("tok-a", now(), now() + 60_000, { error: "no" }, 422))).toBe(false);
    expect(await store.get("k")).toBeNull();
    // Retry with the same key can execute again.
    expect((await store.claim("k", claimRecord("tok-b", now(), now() + 60_000))).acquired).toBe(true);
    expect(await store.complete("k", "tok-b", completedRecord("tok-b", now(), now() + 60_000))).toBe(true);
  });

  it("release is owner-only; set upserts with expiry; delete/clear/cleanupExpired bound growth", async () => {
    const { store, now, advance } = await setup();
    await store.claim("k", claimRecord("tok-a", now(), now() + 60_000));
    expect(await store.release("k", "tok-x")).toBe(false);
    expect(await store.release("k", "tok-a")).toBe(true);
    expect(await store.get("k")).toBeNull();

    // set: expiresAt 0 falls back to now + ttlMs; upsert overwrites.
    await store.set("s", { ...completedRecord("tok-s", now(), 0, "plain text body", 200) }, 2_000);
    let record = await store.get("s");
    expect(record?.expiresAt).toBe(now() + 2_000);
    expect(record?.response?.body).toBe("plain text body"); // string stays a string
    await store.set("s", completedRecord("tok-s", now(), now() + 2_000, { nested: [1, 2] }, 200), 2_000);
    record = await store.get("s");
    expect(record?.response?.body).toEqual({ nested: [1, 2] }); // object stays an object

    await store.set("expired-1", claimRecord("t1", now(), now() + 500), 500);
    await store.set("expired-2", claimRecord("t2", now(), now() + 500), 500);
    advance(501);
    expect(await store.get("expired-1")).toBeNull();
    expect(await store.cleanupExpired()).toBe(2);
    expect(await store.cleanupExpired()).toBe(0);
    expect((await store.get("s"))?.status).toBe("completed");

    await store.delete("s");
    expect(await store.get("s")).toBeNull();
    await store.set("c", claimRecord("tc", now(), now() + 60_000), 60_000);
    await store.clear();
    expect(await store.get("c")).toBeNull();
  });

  it("custom table works; invalid identifiers and executors throw", async () => {
    const { store, client, now } = await setup("my_idempotency");
    expect((await store.claim("k", claimRecord("tok", now(), now() + 60_000))).acquired).toBe(true);
    const rows = await client.execute("SELECT COUNT(*) AS n FROM my_idempotency");
    expect(Number(rows.rows[0]?.n)).toBe(1);

    const declared = declareSqliteIdempotencyTable("my_idempotency");
    expect(getTableName(declared)).toBe("my_idempotency");
    expect(Object.keys(getTableColumns(declared)).sort()).toEqual([
      "claimToken", "createdAt", "expiresAt", "fingerprint", "key",
      "responseBody", "responseHeaders", "responseStatus", "status",
    ]);
    expect(getTableConfig(declared).indexes.map((i) => i.config.name))
      .toEqual(["my_idempotency_expires_at_idx"]);
    expect(getTableName(declareSqliteIdempotencyTable())).toBe("honocube_idempotency");

    for (const bad of ["bad-name", "x; DROP TABLE posts", "9abc", "a b", ""]) {
      expect(() => declareSqliteIdempotencyTable(bad)).toThrow(/Invalid table name/);
      expect(() => createSqliteIdempotencyStorage({ queryRaw: async () => [] }, { table: bad }))
        .toThrow(/Invalid table name/);
    }
    expect(() => createSqliteIdempotencyStorage({} as any)).toThrow(/executor must be/);
  });

  it("runs on a Drizzle db, a getter, and a D1-shaped prepare/bind executor (fake over libSQL)", async () => {
    const { adapter, client, db, now } = await setup();

    const viaDb = createSqliteIdempotencyStorage(db as any, { now });
    expect((await viaDb.claim("db-key", claimRecord("tok-db", now(), now() + 60_000))).acquired).toBe(true);
    expect(await viaDb.complete("db-key", "tok-db", completedRecord("tok-db", now(), now() + 60_000))).toBe(true);

    const viaGetter = createSqliteIdempotencyStorage(() => adapter, { now });
    expect((await viaGetter.get("db-key"))?.status).toBe("completed");

    // D1-shaped fake: prepare(sql).bind(...params).all() -> { results, meta }.
    // This verifies our statement/param rendering, not live D1.
    const d1Shaped = {
      prepare: (sqlText: string) => ({
        bind: (...args: unknown[]) => ({
          all: async () => {
            const result = await client.execute({ sql: sqlText, args: args as any[] });
            return { results: result.rows, success: true, meta: { changes: result.rowsAffected } };
          },
        }),
      }),
    };
    const viaD1 = createSqliteIdempotencyStorage(d1Shaped as any, { now });
    const race = await Promise.all([
      viaD1.claim("d1-key", claimRecord("tok-1", now(), now() + 60_000)),
      createSqliteIdempotencyStorage(d1Shaped as any, { now })
        .claim("d1-key", claimRecord("tok-2", now(), now() + 60_000)),
    ]);
    expect(race.filter((r) => r.acquired)).toHaveLength(1);
    const owner = (await viaD1.get("d1-key"))?.claimToken as string;
    expect(await viaD1.complete("d1-key", owner, completedRecord(owner, now(), now() + 60_000, "d1 body", 200))).toBe(true);
    expect((await viaD1.get("d1-key"))?.response?.body).toBe("d1 body");
    expect(await viaD1.cleanupExpired()).toBe(0);
  });

  it.each(["workers", "node-multi"] as const)(
    "runtime %s with the shipped store: no implicit-memory failure, 2xx replay, non-2xx retry",
    async (runtime) => {
      const { adapter, client } = await createTestDb();
      await client.executeMultiple(DDL("honocube_idempotency"));
      const storage = createSqliteIdempotencyStorage(adapter);
      expect(isMemoryStore(storage)).toBe(false);

      const warns: string[] = [];
      let created = 0;
      let failFirst = true;
      const app = createApp({
        adapter,
        runtime,
        logger: {
          info: () => {}, warn: (m: string) => warns.push(m),
          error: () => {}, debug: () => {},
        },
        idempotency: { enabled: true, storage },
      } as any);
      const resource = app.defineResource({
        public: true, name: "posts", table: posts,
        validator: z.object({ title: z.string() }),
        hooks: {
          beforeCreate: () => {
            if (failFirst) {
              failFirst = false;
              throw new ApiError(422, "UNPROCESSABLE", "first attempt fails");
            }
          },
          afterCreate: () => { created++; },
        },
      } as any);
      expect(warns.join("\n")).not.toMatch(/HONOCUBE_MEMORY_STORE_IDEMPOTENCY/);

      const request = () => resource.request("/", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": "order-1" },
        body: JSON.stringify({ title: "Shared store post" }),
      });

      // Non-2xx first attempt releases the claim: same key retries.
      const failed = await request();
      expect(failed.status).toBe(422);
      expect(created).toBe(0);

      const first = await request();
      expect(first.status).toBe(201);
      expect(first.headers.get("Idempotent-Replayed")).toBeNull();
      const firstJson = await first.json();
      expect(created).toBe(1);

      const replay = await request();
      expect(replay.status).toBe(201);
      expect(replay.headers.get("Idempotent-Replayed")).toBe("true");
      expect(await replay.json()).toEqual(firstJson);
      expect(created).toBe(1);
    }
  );
});
