import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";

// P0.3 / H2: outbox and audit payloads go through the system projector —
// hidden fields always stripped, FLAC-restricted stripped/masked — with
// audit exclude/mask config additive on top. includeRestrictedFields is
// the explicit per-resource opt-in for FLAC fields (never hidden).
describe("projection: outbox/audit system projection (H2)", () => {
  const validator = z.object({
    title: z.string().optional(),
    content: z.string().optional(),
    price: z.number().optional(),
    slug: z.string().optional(),
  });
  const json = (method: string, body: any) => ({
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  function capture() {
    const auditEntries: any[] = [];
    const outboxEntries: any[] = [];
    const plugin = {
      name: "capture",
      apiVersion: 1,
      capabilities: { auditSink: true, outboxSink: true },
      register() {},
      auditSink: (entry: any) => auditEntries.push(entry),
      outboxSink: (entry: any) => outboxEntries.push(entry),
    };
    return { auditEntries, outboxEntries, plugin };
  }

  async function setup(extra: any = {}) {
    const { adapter } = await createTestDb();
    const cap = capture();
    const app = createApp({
      adapter,
      getContext: () => ({ role: "admin", userId: 1 }),
      plugins: [cap.plugin],
      audit: { mode: "sync" },
    } as any);
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      validator,
      public: true,
      hidden: ["content"],
      fields: {
        price: { read: ["admin"] },
        slug: { read: ["admin"], mask: "***" },
      },
      audit: { includeSnapshots: true, excludeFields: ["title"] },
      outbox: true,
      ...extra,
    } as any);
    return { adapter, resource, ...cap };
  }

  it("create: outbox/audit payloads carry no hidden or FLAC-restricted values", async () => {
    const { resource, auditEntries, outboxEntries } = await setup();
    const res = await resource.request("/", json("POST", {
      title: "t", content: "TOPSECRET", price: 42, slug: "secret-slug",
    }));
    expect(res.status).toBe(201);

    expect(outboxEntries).toHaveLength(1);
    const payload = outboxEntries[0].payload;
    expect(payload.data.content).toBeUndefined();
    expect(payload.data.price).toBeUndefined();
    expect(payload.data.slug).toBe("***");
    expect(JSON.stringify(payload)).not.toContain("TOPSECRET");

    expect(auditEntries).toHaveLength(1);
    const entry = auditEntries[0];
    expect(JSON.stringify(entry)).not.toContain("TOPSECRET");
    expect(JSON.stringify(entry)).not.toContain("secret-slug");
    // audit excludeFields stays additive: title excluded from diff/snapshot
    expect(entry.diff.map((d: any) => d.field)).not.toContain("title");
    expect(entry.diff.map((d: any) => d.field)).not.toContain("content");
    expect(entry.newData?.content).toBeUndefined();
    expect(entry.newData?.price).toBeUndefined();
    expect(entry.newData?.title).toBeUndefined();
  });

  it("update: previous/diff/snapshots are system-projected too", async () => {
    const { adapter, resource, auditEntries, outboxEntries } = await setup();
    const row: any = await adapter.insert(posts, {
      title: "old", content: "TOPSECRET", price: 1, slug: "old-slug",
    });
    const res = await resource.request(`/${row.id}`, json("PATCH", { price: 2, content: "NEWSECRET" }));
    expect(res.status).toBe(200);

    const payload = outboxEntries.at(-1).payload;
    expect(JSON.stringify(payload)).not.toContain("TOPSECRET");
    expect(JSON.stringify(payload)).not.toContain("NEWSECRET");
    expect(payload.previous.content).toBeUndefined();
    expect(payload.previous.price).toBeUndefined();
    expect(payload.data.price).toBeUndefined();

    const entry = auditEntries.at(-1);
    expect(JSON.stringify(entry)).not.toContain("TOPSECRET");
    expect(JSON.stringify(entry)).not.toContain("NEWSECRET");
    expect(entry.oldData?.content).toBeUndefined();
    expect(entry.newData?.price).toBeUndefined();
    const priceDiff = entry.diff.find((d: any) => d.field === "price");
    if (priceDiff) {
      expect(priceDiff.from).not.toBe(1);
      expect(priceDiff.to).not.toBe(2);
    }
  });

  it("delete: previous snapshot is system-projected", async () => {
    const { adapter, resource, outboxEntries } = await setup();
    const row: any = await adapter.insert(posts, { title: "t", content: "TOPSECRET", price: 9 });
    const res = await resource.request(`/${row.id}`, { method: "DELETE" });
    expect(res.status).toBe(200);
    const payload = outboxEntries.at(-1).payload;
    expect(JSON.stringify(payload)).not.toContain("TOPSECRET");
    expect(payload.previous.content).toBeUndefined();
    expect(payload.previous.price).toBeUndefined();
  });

  it("includeRestrictedFields opts FLAC fields back in, hidden stays stripped", async () => {
    const { resource, outboxEntries } = await setup({ includeRestrictedFields: true });
    const res = await resource.request("/", json("POST", {
      title: "t", content: "TOPSECRET", price: 42, slug: "s",
    }));
    expect(res.status).toBe(201);
    const payload = outboxEntries[0].payload;
    expect(payload.data.price).toBe(42);
    expect(payload.data.slug).toBe("s");
    expect(payload.data.content).toBeUndefined();
  });

  it("includeRestrictedFields as a list opts in only named fields", async () => {
    const { resource, outboxEntries } = await setup({ includeRestrictedFields: ["price"] });
    await resource.request("/", json("POST", { title: "t", price: 42, slug: "secret-slug" }));
    const payload = outboxEntries[0].payload;
    expect(payload.data.price).toBe(42);
    expect(payload.data.slug).toBe("***");
  });
});
