import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApi } from "../src/app.js";
import { createDb } from "../src/db.js";

/**
 * The example exercised in-process (api.request) against in-memory
 * libSQL with the checked-in migration — no @hono/node-server
 * needed. Serving is a one-line `serve({ fetch: api.fetch })`
 * (see src/index.ts).
 */
const API_KEY = "test-api-key";
const headers = { "content-type": "application/json", "x-api-key": API_KEY };

let api: ReturnType<typeof createApi>;

beforeAll(async () => {
  const { client, adapter, idempotencyStorage, auditStore } = createDb(":memory:");
  for (const name of ["0001_init.sql", "0002_audit_logs.sql"]) {
    const migration = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../migrations", name),
      "utf8"
    );
    await client.executeMultiple(migration);
  }
  api = createApi({ adapter, apiKey: API_KEY, idempotencyStorage, auditStore });
});

describe("api-node example", () => {
  it("GET /health is unauthenticated", async () => {
    const res = await api.request("/health");
    expect(res.status).toBe(200);
    expect((await res.json() as any).data.status).toBe("ok");
  });

  it("rejects missing and wrong API keys (resource and docs)", async () => {
    expect((await api.request("/posts")).status).toBe(401);
    expect(
      (await api.request("/posts", { headers: { "x-api-key": "wrong-key-123" } })).status
    ).toBe(401);
    expect((await api.request("/docs")).status).toBe(401);
    expect((await api.request("/openapi.json")).status).toBe(401);
  });

  it("fails closed when API_KEY is not configured", async () => {
    const { adapter, idempotencyStorage, auditStore } = createDb(":memory:");
    const unconfigured = createApi({
      adapter,
      apiKey: undefined,
      idempotencyStorage,
      auditStore,
    });
    const res = await unconfigured.request("/posts", { headers });
    expect(res.status).toBe(500);
    expect((await res.json() as any).error.code).toBe("API_KEY_NOT_CONFIGURED");
  });

  it("creates, lists, aggregates and serves guarded docs with the key", async () => {
    const create = await api.request("/posts", {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "Hello Node", content: "First post" }),
    });
    expect(create.status).toBe(201);
    const created = (await create.json() as any).data;
    expect(created.title).toBe("Hello Node");

    const list = await api.request("/posts", { headers });
    expect(list.status).toBe(200);
    expect((await list.json() as any).data).toHaveLength(1);

    const aggregate = await api.request("/posts/aggregate?metrics=count", { headers });
    expect(aggregate.status).toBe(200);

    expect((await api.request("/docs", { headers })).status).toBe(200);
    const spec = await api.request("/openapi.json", { headers });
    expect(spec.status).toBe(200);
    expect((await spec.json() as any).openapi).toBe("3.1.0");
  });

  it("replays an Idempotency-Key instead of creating twice", async () => {
    const init = {
      method: "POST",
      headers: { ...headers, "idempotency-key": "example-key-1" },
      body: JSON.stringify({ title: "Idempotent post" }),
    };
    const first = await api.request("/posts", init);
    const second = await api.request("/posts", init);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect((await second.json() as any).data.id).toBe((await first.json() as any).data.id);
  });

  it("records post mutations in the audit plugin table (end to end)", async () => {
    const create = await api.request("/posts", {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "Audited post" }),
    });
    expect(create.status).toBe(201);
    const created = (await create.json() as any).data;

    // /audit-logs is behind the same API-key gate.
    expect((await api.request("/audit-logs")).status).toBe(401);

    const res = await api.request(
      `/audit-logs/resource/posts/${created.id}`,
      { headers }
    );
    expect(res.status).toBe(200);
    const entries = (await res.json() as any).data;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      resource: "posts",
      recordId: String(created.id),
      action: "create",
    });
  });
});
