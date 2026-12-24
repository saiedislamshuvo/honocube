import { describe, it, expect, vi } from "vitest";
import {
  defineCollection,
  createApiClient,
  createResourceBinding,
  paginationMetaOf,
} from "../src/index.js";

function harness() {
  const calls: Array<{ url: string; method: string; body?: any }> = [];
  const fetchFn = vi.fn(async (url: string, init?: any) => {
    calls.push({
      url,
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(init.body) : undefined,
    });
    return new Response(
      JSON.stringify({ success: true, data: { id: 1, title: "A" }, meta: { total: 1 } }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  });
  const client = createApiClient({
    apiBaseUrl: "http://api.test",
    fetch: fetchFn as any,
    idempotency: { enabled: false },
  });
  const collection = defineCollection({
    name: "docs",
    endpoint: "/records",
    fields: {
      id: { type: "number", readOnly: true },
      title: { type: "text" },
      status: { type: "select", options: ["draft", "approved"] },
    },
    methods: [
      "list", "detail", "create", "update", "delete",
      "transition", "restore", "aggregate", "batch-delete", "batch-update",
    ],
    metadata: true,
    softDelete: "deletedAt",
    workflow: {
      field: "status",
      actions: { approve: { from: "draft", to: "approved" } },
    },
  });
  return { calls, client, collection, binding: createResourceBinding(collection, client) };
}

describe("resource binding", () => {
  it("list sends the real wire contract: sort+order, q, filters, trashed", async () => {
    const { calls, binding } = harness();
    await binding.list({
      page: 2, limit: 10, sort: "-title", search: "hello",
      filters: { status: "draft" }, trashed: true,
    });
    const url = new URL(calls[0].url);
    expect(url.pathname).toBe("/records");
    expect(url.searchParams.get("sort")).toBe("title");
    expect(url.searchParams.get("order")).toBe("desc");
    expect(url.searchParams.get("q")).toBe("hello");
    expect(url.searchParams.get("status")).toBe("draft");
    expect(url.searchParams.get("trashed")).toBe("true");
    expect(url.searchParams.get("page")).toBe("2");
  });

  it("sort strings translate in the client for any caller", async () => {
    const { calls, client } = harness();
    await client.get("/records", { sort: "title:asc" });
    const url = new URL(calls[0].url);
    expect(url.searchParams.get("sort")).toBe("title");
    expect(url.searchParams.get("order")).toBe("asc");
  });

  it("unmounted opt-in methods throw before any request", async () => {
    const { calls, binding } = harness();
    await expect(binding.batchCreate([{ title: "x" }])).rejects.toThrow(/batch-create/);
    await expect(binding.importRows([])).rejects.toThrow(/import/);
    expect(calls).toHaveLength(0);
  });

  it("restore/aggregate/batch use mounted opt-in routes", async () => {
    const { calls, binding } = harness();
    await binding.restore(7);
    await binding.aggregate({ metrics: ["count", "sum:price"], groupBy: "status" });
    await binding.batchDelete([1, 2]);
    await binding.batchUpdate([1], { title: "B", status: "approved" } as any);
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "POST /records/7/restore",
      "GET /records/aggregate",
      "POST /records/batch-delete",
      "PATCH /records/batch-update",
    ]);
    const agg = new URL(calls[1].url);
    expect(agg.searchParams.get("metrics")).toBe("count,sum:price");
    expect(agg.searchParams.get("groupBy")).toBe("status");
    // Kernel/workflow fields never ride a batch payload.
    expect(calls[3].body).toEqual({ ids: [1], data: { title: "B" } });
  });

  it("create merges submitted metadata into the returned record", async () => {
    const { binding } = harness();
    const res: any = await binding.create({
      title: "A",
      metadata: { priority: "high" },
    } as any);
    expect(res.data.metadata).toEqual({ priority: "high" });
    expect(res.data.priority).toBe("high");
  });

  it("audit + metadata plugin routes derive from the collection name", async () => {
    const { calls, binding } = harness();
    await binding.auditTrail(9);
    await binding.metadataDefinitions();
    await binding.metadataValuesMany([1, 2]);
    expect(calls.map((c) => new URL(c.url).pathname + new URL(c.url).search)).toEqual([
      "/audit-logs/resource/docs/9",
      "/metadata/definitions?resource=docs",
      "/metadata/docs?recordIds=1%2C2",
    ]);
  });

  it("paginationMetaOf reads flat and legacy nested meta", () => {
    expect(paginationMetaOf({ success: true, data: [], meta: { total: 5, page: 1 } }).total).toBe(5);
    expect(
      paginationMetaOf({ success: true, data: [], meta: { pagination: { total: 7 } } }).total
    ).toBe(7);
    expect(paginationMetaOf(undefined)).toEqual({});
  });
});
