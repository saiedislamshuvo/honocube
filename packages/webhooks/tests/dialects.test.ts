import { describe, it, expect, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tenantScope } from "@honocube/contracts";
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { drizzle as drizzleMysqlProxy } from "drizzle-orm/mysql-proxy";
// Shared Phase 0 foundation: gist derivation + dialect harness live
// with the kernel package; plugin tests reuse them (dev-time only,
// no runtime dependency on @honocube/api).
import {
  deriveTableGist,
  renderTableGistsMarkdown,
} from "../../api/src/schema/gists.js";
import {
  setupDialect,
  dialectLabel,
  type DialectHarness,
} from "../../api/tests/fixtures/dialect-harness.js";
import {
  createDrizzleOutboxStore,
  createDrizzleDeliveryStore,
  createDrizzleWebhookEndpointStore,
} from "../src/drizzle.js";
import { createWebhookPlugin } from "../src/plugin.js";
import {
  declareOutboxTable as sqliteOutbox,
  declareWebhookDeliveryTable as sqliteDelivery,
  declareWebhookEndpointTable as sqliteEndpoint,
} from "../src/schema/sqlite.js";
import {
  declareOutboxTable as postgresOutbox,
  declareWebhookDeliveryTable as postgresDelivery,
  declareWebhookEndpointTable as postgresEndpoint,
} from "../src/schema/postgres.js";
import {
  declareOutboxTable as mysqlOutbox,
  declareWebhookDeliveryTable as mysqlDelivery,
  declareWebhookEndpointTable as mysqlEndpoint,
} from "../src/schema/mysql.js";

/**
 * Table-ports Phase 2 dialect matrix for webhooks (outbox, deliveries,
 * endpoints). Tiers, labelled honestly: sqlite live, postgresql live
 * via pglite, d1 live via miniflare (optional scratch drivers, skipped
 * by name when absent), mysql SIMULATED/SQL-generation only
 * (mysql-proxy packet handler — no live MySQL in this environment).
 */
const here = dirname(fileURLToPath(import.meta.url));
const gists = [
  deriveTableGist("webhooks", "sqlite", "declareOutboxTable", sqliteOutbox()),
  deriveTableGist("webhooks", "postgresql", "declareOutboxTable", postgresOutbox()),
  deriveTableGist("webhooks", "mysql", "declareOutboxTable", mysqlOutbox()),
  deriveTableGist("webhooks", "sqlite", "declareWebhookDeliveryTable", sqliteDelivery()),
  deriveTableGist("webhooks", "postgresql", "declareWebhookDeliveryTable", postgresDelivery()),
  deriveTableGist("webhooks", "mysql", "declareWebhookDeliveryTable", mysqlDelivery()),
  deriveTableGist("webhooks", "sqlite", "declareWebhookEndpointTable", sqliteEndpoint()),
  deriveTableGist("webhooks", "postgresql", "declareWebhookEndpointTable", postgresEndpoint()),
  deriveTableGist("webhooks", "mysql", "declareWebhookEndpointTable", mysqlEndpoint()),
];
const gistSql = (dialect: string) =>
  gists.filter((g) => g.dialect === dialect).map((g) => g.sql).join("\n");

describe("webhook table gists", () => {
  it("shipped schema SQL and docs partial match the factory derivation", () => {
    for (const [dialect, label] of [
      ["sqlite", "sqlite"],
      ["postgresql", "postgres"],
      ["mysql", "mysql"],
    ] as const) {
      const file = readFileSync(resolve(here, `../schema/${label}.sql`), "utf8");
      expect(file).toContain(gistSql(dialect));
      expect(file).toContain("do not edit by hand");
    }
    const partial = readFileSync(
      resolve(here, "../../../apps/docs/docs/guides/_webhooks-table-gists.md"),
      "utf8"
    );
    expect(partial).toBe(renderTableGistsMarkdown(gists));
  });

  it("historical shipped-SQL traps are gone (SIMULATED tier shape for mysql)", () => {
    // PostgreSQL attempt was BOOLEAN; MySQL primary keys were TEXT.
    expect(gistSql("postgresql")).toContain('"attempt" integer NOT NULL DEFAULT 1');
    expect(gistSql("postgresql")).not.toMatch(/"attempt" boolean/);
    expect(gistSql("mysql")).not.toMatch(/text\s+PRIMARY KEY/i);
    expect(gistSql("mysql")).toContain("`attempt` int NOT NULL DEFAULT 1");
    expect(gistSql("mysql")).toContain("`payload` json");
    // next_retry_at must accept far-future years: datetime(3), not
    // 2038-capped timestamp (live-verified ER_TRUNCATED_WRONG_VALUE).
    expect(gistSql("mysql")).toContain("`next_retry_at` datetime(3) NULL");
    expect(gistSql("mysql")).toContain("`created_at` datetime(3) NOT NULL");
    expect(gistSql("postgresql")).toContain('"payload" jsonb');
    expect(gistSql("postgresql")).toContain('"created_at" timestamptz NOT NULL');
  });

  it("plugin stores are explicit: missing store fails at construction", () => {
    expect(() => createWebhookPlugin({} as any)).toThrow(/endpointStore is required/);
    expect(() =>
      createWebhookPlugin({ endpointStore: {} as any } as any)
    ).toThrow(/outboxStore is required/);
  });

  it("adapters fail fast on tables missing required columns", () => {
    const table = sqliteTable("nope", { id: text("id").primaryKey() });
    expect(() => createDrizzleOutboxStore({ db: {}, table })).toThrow(
      /webhook outbox store: table is missing required column/
    );
    expect(() => createDrizzleWebhookEndpointStore({ db: {}, table })).toThrow(
      /webhook endpoint store: table is missing required column/
    );
  });
});

const harnesses: DialectHarness[] = [];
afterAll(async () => {
  for (const harness of harnesses) await harness.cleanup();
});

const tablesFor = (dialect: string) =>
  dialect === "postgresql"
    ? { outbox: postgresOutbox(), delivery: postgresDelivery(), endpoint: postgresEndpoint() }
    : { outbox: sqliteOutbox(), delivery: sqliteDelivery(), endpoint: sqliteEndpoint() };

for (const dialect of ["sqlite", "postgresql", "d1"] as const) {
  const gistDialect = dialect === "d1" ? "sqlite" : dialect;
  describe(`webhook stores — ${dialectLabel(dialect)}`, () => {
    it("executes gist SQL; outbox/delivery/endpoint round-trip tenant-scoped", { timeout: 60_000 }, async (ctx) => {
      const harness = await setupDialect(dialect);
      if (!harness) {
        ctx.skip(`${dialectLabel(dialect)} driver not installed (scratch-only dependency)`);
        return;
      }
      harnesses.push(harness);
      await harness.execSql(gistSql(gistDialect));
      const tables = tablesFor(gistDialect);
      const outbox = createDrizzleOutboxStore({ db: harness.db, table: tables.outbox });
      const deliveries = createDrizzleDeliveryStore({ db: harness.db, table: tables.delivery });
      const endpoints = createDrizzleWebhookEndpointStore({
        db: harness.db,
        table: tables.endpoint,
        initialEndpoints: [
          {
            id: "seeded",
            url: "https://hooks.test/seeded",
            secret: "whsec_seed",
            events: ["posts.create"],
            enabled: true,
            tenantId: "tenant-a",
          },
        ],
      });

      // Outbox: JSON payload/headers + timestamps round-trip; listDue
      // honours nextRetryAt; updateStatus transitions.
      await outbox.record({
        id: "ob1",
        resource: "posts",
        recordId: "1",
        event: "create",
        payload: { title: "hello", n: 3 },
        headers: { "x-trace": "t1" },
        tenantId: "tenant-a",
        status: "pending",
        attempts: 0,
        nextRetryAt: null,
        createdAt: "2026-12-24T10:00:00.000Z",
        updatedAt: null,
      });
      await outbox.record({
        id: "ob2",
        resource: "posts",
        recordId: "2",
        event: "create",
        payload: "raw-string-payload",
        tenantId: "tenant-a",
        status: "pending",
        attempts: 1,
        nextRetryAt: "2999-01-01T00:00:00.000Z",
        createdAt: "2026-12-24T10:01:00.000Z",
      });
      const due = await outbox.listDue!(50);
      expect(due.map((e) => e.id)).toEqual(["ob1"]);
      expect(due[0]!.payload).toEqual({ title: "hello", n: 3 });
      expect(due[0]!.headers).toEqual({ "x-trace": "t1" });
      expect(due[0]!.createdAt).toBe("2026-12-24T10:00:00.000Z");
      await outbox.updateStatus!("ob1", {
        status: "delivered",
        attempts: 1,
        lastError: null,
        nextRetryAt: null,
      });
      expect(await outbox.listDue!(50)).toHaveLength(0);
      // Claim gate: terminal records and duplicate attempts claim
      // nothing; the next attempt claims exactly once.
      expect(await outbox.claim!("ob1", 2)).toBe(false);
      expect(await outbox.claim!("ob2", 1)).toBe(false);
      expect(await outbox.claim!("ob2", 2)).toBe(true);
      expect(await outbox.claim!("ob2", 2)).toBe(false);
      expect((await outbox.get!("ob2"))?.status).toBe("processing");
      expect((await outbox.listByStatus!("processing")).map((e) => e.id)).toEqual(["ob2"]);
      // Pre-enqueue claim is pending-only: terminal (ob1) and
      // already-processing (ob2) records claim nothing.
      expect(await outbox.claimPending!("ob1")).toBe(false);
      expect(await outbox.claimPending!("ob2")).toBe(false);
      // Recovery reset is conditional on the exact attempt count
      // read: a stale expectation loses, the current one resets.
      expect(await outbox.resetClaim!("ob2", 1)).toBe(false);
      expect((await outbox.get!("ob2"))?.attempts).toBe(2);
      expect(await outbox.resetClaim!("ob2", 2)).toBe(true);
      expect((await outbox.get!("ob2"))?.attempts).toBe(0);
      expect((await outbox.get!("ob2"))?.status).toBe("processing");
      // A pending record claims exactly once, attempts untouched.
      await outbox.record({
        id: "ob3",
        resource: "posts",
        recordId: "3",
        event: "create",
        payload: { title: "pending" },
        tenantId: "tenant-a",
        status: "pending",
        attempts: 1,
        nextRetryAt: "2999-01-01T00:00:00.000Z",
        createdAt: "2026-12-24T10:02:00.000Z",
      });
      expect(await outbox.claimPending!("ob3")).toBe(true);
      expect(await outbox.claimPending!("ob3")).toBe(false);
      expect((await outbox.get!("ob3"))?.attempts).toBe(1);
      expect((await outbox.get!("ob3"))?.nextRetryAt).toBeNull();
      await outbox.clear!(tenantScope("tenant-b"));
      await outbox.clear!(tenantScope("tenant-a"));
      expect(await outbox.listDue!(50)).toHaveLength(0);

      // Endpoints: seeded initial endpoint visible, boolean + JSON
      // events/headers + timestamps round-trip, tenant isolation.
      const seeded = await endpoints.get("seeded", tenantScope("tenant-a"));
      expect(seeded?.events).toEqual(["posts.create"]);
      expect(seeded?.enabled).toBe(true);
      expect(await endpoints.get("seeded", tenantScope("tenant-b"))).toBeUndefined();
      const registered = await endpoints.register({
        id: "ep1",
        url: "https://hooks.test/a",
        secret: "whsec_a",
        events: ["orders.*"],
        headers: { "x-key": "v" },
        enabled: false,
        tenantId: "tenant-a",
      });
      const fetched = await endpoints.get("ep1", tenantScope("tenant-a"));
      expect(fetched?.enabled).toBe(false);
      expect(fetched?.disabled).toBe(true);
      expect(fetched?.headers).toEqual({ "x-key": "v" });
      expect(fetched?.createdAt).toBe(registered.createdAt);
      const updated = await endpoints.update(
        "ep1",
        { enabled: true },
        tenantScope("tenant-a")
      );
      expect(updated?.enabled).toBe(true);
      expect((await endpoints.get("ep1", tenantScope("tenant-a")))?.enabled).toBe(true);
      expect(await endpoints.delete("ep1", tenantScope("tenant-b"))).toBe(false);
      expect(await endpoints.delete("ep1", tenantScope("tenant-a"))).toBe(true);

      // Deliveries: attempt integer, JSON payload, status filter.
      await deliveries.record({
        id: "del1",
        tenantId: "tenant-a",
        outboxId: "ob1",
        endpointUrl: "https://hooks.test/a",
        event: "create",
        attempt: 2,
        statusCode: 200,
        durationMs: 12,
        error: null,
        requestHeaders: { "content-type": "application/json" },
        requestPayload: { title: "hello" },
        responseBody: "ok",
        timestamp: "2026-12-24T10:02:00.000Z",
      });
      await deliveries.record({
        id: "del2",
        tenantId: "tenant-a",
        endpointUrl: "https://hooks.test/a",
        event: "create",
        attempt: 1,
        statusCode: 500,
        durationMs: 30,
        error: "boom",
        timestamp: "2026-12-24T10:03:00.000Z",
      });
      const del = await deliveries.get("del1", tenantScope("tenant-a"));
      expect(del?.attempt).toBe(2);
      expect(del?.requestPayload).toEqual({ title: "hello" });
      expect(del?.timestamp).toBe("2026-12-24T10:02:00.000Z");
      expect(await deliveries.get("del1", tenantScope("tenant-b"))).toBeUndefined();
      const failures = await deliveries.list({
        tenant: tenantScope("tenant-a"),
        status: "failure",
      });
      expect(failures.map((d) => d.id)).toEqual(["del2"]);
      await deliveries.clear(tenantScope("tenant-a"));
      expect(await deliveries.list({ tenant: tenantScope("tenant-a") })).toHaveLength(0);
    });
  });
}

describe("webhook stores — renamed columns via mapping (sqlite live)", () => {
  it("maps canonical fields onto existing tables' properties", async () => {
    const harness = await setupDialect("sqlite");
    harnesses.push(harness!);
    await harness!.execSql(`CREATE TABLE legacy_endpoints (
      id TEXT PRIMARY KEY, label TEXT, description TEXT, url TEXT NOT NULL,
      signing_key TEXT NOT NULL, events TEXT, headers TEXT,
      active INTEGER NOT NULL DEFAULT 1, org_id TEXT,
      created_at TEXT, updated_at TEXT
    )`);
    const table = sqliteTable("legacy_endpoints", {
      id: text("id").primaryKey(),
      label: text("label"),
      description: text("description"),
      url: text("url").notNull(),
      signingKey: text("signing_key").notNull(),
      events: text("events"),
      headers: text("headers"),
      active: integer("active").notNull().default(1),
      orgId: text("org_id"),
      createdAt: text("created_at"),
      updatedAt: text("updated_at"),
    });
    const endpoints = createDrizzleWebhookEndpointStore({
      db: harness!.db,
      table,
      columns: {
        name: "label",
        secret: "signingKey",
        enabled: "active",
        tenantId: "orgId",
      },
    });
    await endpoints.register({
      id: "ep1",
      name: "Legacy",
      url: "https://hooks.test/legacy",
      secret: "whsec_legacy",
      events: ["*"],
      enabled: true,
      tenantId: "tenant-a",
    });
    const fetched = await endpoints.get("ep1", tenantScope("tenant-a"));
    expect(fetched?.name).toBe("Legacy");
    expect(fetched?.secret).toBe("whsec_legacy");
    // Plain-integer enabled column shaped 1/0, read back as boolean.
    expect(fetched?.enabled).toBe(true);
    expect(await endpoints.list(tenantScope("tenant-b"))).toHaveLength(0);
  });
});

describe("webhook stores — mysql (SIMULATED, SQL-generation only)", () => {
  it("generates statements with native JSON, Date timestamps, boolean enabled", async () => {
    const seen: Array<{ sql: string; params: unknown[]; method: string }> = [];
    let selects = 0;
    const db = drizzleMysqlProxy(async (sqlText, params, method) => {
      seen.push({ sql: sqlText, params, method });
      // First select is register()'s existence check: no row yet.
      if (method === "all" && selects++ === 0) return { rows: [] };
      if (method === "all") {
        return {
          rows: [[
            "ep1", null, null, "https://hooks.test/a", "whsec_a",
            ["orders.*"], { "x-key": "v" }, 1, "tenant-a",
            "2026-12-24 10:00:00.000",
            "2026-12-24 10:00:00.000",
          ]],
        };
      }
      return { rows: [{ insertId: 0, affectedRows: 1 }] };
    });
    const endpoints = createDrizzleWebhookEndpointStore({ db, table: mysqlEndpoint() });
    await endpoints.register({
      id: "ep1",
      url: "https://hooks.test/a",
      secret: "whsec_a",
      events: ["orders.*"],
      headers: { "x-key": "v" },
      enabled: true,
      tenantId: "tenant-a",
      createdAt: "2026-12-24T10:00:00.000Z",
    });
    const insert = seen.find((s) => s.sql.startsWith("insert"))!;
    expect(insert.sql).toContain("`webhook_endpoints`");
    // Native json: serialized once by drizzle, never double-encoded.
    expect(insert.params).toContain(JSON.stringify(["orders.*"]));
    expect(insert.params).not.toContain(JSON.stringify(JSON.stringify(["orders.*"])));
    expect(insert.params).toContain("2026-12-24 10:00:00.000");

    const fetched = await endpoints.get("ep1", tenantScope("tenant-a"));
    expect(fetched?.events).toEqual(["orders.*"]);
    expect(fetched?.enabled).toBe(true);
    expect(fetched?.createdAt).toBe("2026-12-24T10:00:00.000Z");

    // Outbox insert against mysql factory shapes payload/timestamps.
    const outbox = createDrizzleOutboxStore({ db, table: mysqlOutbox() });
    await outbox.record({
      id: "ob1",
      resource: "posts",
      recordId: "1",
      event: "create",
      payload: { title: "hello" },
      tenantId: "tenant-a",
      status: "pending",
      attempts: 0,
      createdAt: "2026-12-24T10:00:00.000Z",
    });
    const outboxInsert = seen.filter((s) => s.sql.startsWith("insert")).at(-1)!;
    expect(outboxInsert.sql).toContain("`webhook_outboxes`");
    expect(outboxInsert.params).toContain(JSON.stringify({ title: "hello" }));
    expect(outboxInsert.params).toContain("2026-12-24 10:00:00.000");
    void mysqlDelivery;
  });
});
