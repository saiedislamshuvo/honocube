import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";

// P0.3: computed fields run after hidden/FLAC removal — they see the
// caller-visible row, so a computed field cannot launder a hidden or
// FLAC-denied value back into the response.
describe("projection: computed fields see caller-visible row", () => {
  it("computed resolver does not receive hidden or FLAC-denied fields", async () => {
    const { adapter } = await createTestDb();
    let role = "user";
    const app = createApp({ adapter, getContext: () => ({ role }) });
    const seen: any[] = [];
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      validator: z.object({ title: z.string().optional() }),
      public: true,
      hidden: ["content"],
      fields: { price: { read: ["admin"] } },
      computed: {
        leak: (record: any) => {
          seen.push({ ...record });
          return record.content ?? record.price ?? "clean";
        },
      },
    } as any);
    const row: any = await adapter.insert(posts, { title: "t", content: "TOPSECRET", price: 42 });

    const res = await resource.request(`/${row.id}`);
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.data.content).toBeUndefined();
    expect(body.data.price).toBeUndefined();
    expect(body.data.leak).toBe("clean");
    expect(seen[0].content).toBeUndefined();
    expect(seen[0].price).toBeUndefined();

    // Admin still cannot see the hidden field through computed, but the
    // FLAC-allowed price is visible to the resolver.
    role = "admin";
    const adminBody: any = await (await resource.request(`/${row.id}`)).json();
    expect(adminBody.data.price).toBe(42);
    expect(adminBody.data.leak).toBe(42);
    expect(seen.at(-1).content).toBeUndefined();
  });

  it("a computed field that is itself hidden is stripped", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, getContext: () => ({}) });
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      validator: z.object({ title: z.string().optional() }),
      public: true,
      hidden: ["internalScore"],
      computed: { internalScore: () => 99, label: () => "ok" },
    } as any);
    const row: any = await adapter.insert(posts, { title: "t" });
    const body: any = await (await resource.request(`/${row.id}`)).json();
    expect(body.data.internalScore).toBeUndefined();
    expect(body.data.label).toBe("ok");
  });
});
