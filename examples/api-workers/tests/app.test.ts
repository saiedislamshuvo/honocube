import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import {
  createDrizzleAdapter,
  createSqliteIdempotencyStorage,
} from "@honocube/api";
import { createApi } from "../src/app.js";

/**
 * The example exercised without Cloudflare: the same createApi
 * factory, backed by in-memory libSQL (SQLite dialect, like D1)
 * and the checked-in migration. `runtime: "workers"` is declared
 * inside createApi, so this also proves the fail-fast defaults are
 * satisfied by the shipped idempotency store. Live D1 is NOT
 * covered here — see the deploy guide.
 */
const API_KEY = "test-api-key";
const headers = { "content-type": "application/json", "x-api-key": API_KEY };

let api: ReturnType<typeof createApi>;

beforeAll(async () => {
  const client = createClient({ url: ":memory:" });
  const migration = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../migrations/0001_init.sql"),
    "utf8"
  );
  await client.executeMultiple(migration);
  const adapter = createDrizzleAdapter(drizzle(client), {
    dialect: "sqlite",
    driver: "libsql",
  });
  api = createApi({
    adapter,
    getApiKey: () => API_KEY,
    idempotencyStorage: createSqliteIdempotencyStorage(adapter),
  });
});

describe("api-workers example", () => {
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

  it("creates, lists, aggregates and serves guarded docs with the key", async () => {
    const create = await api.request("/posts", {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "Hello Workers", content: "First post" }),
    });
    expect(create.status).toBe(201);
    const created = (await create.json() as any).data;
    expect(created.title).toBe("Hello Workers");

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

    const list = await api.request("/posts?limit=100", { headers });
    const titles = (await list.json() as any).data.map((p: any) => p.title);
    expect(titles.filter((t: string) => t === "Idempotent post")).toHaveLength(1);
  });
});
