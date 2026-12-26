import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { evaluateFieldRule } from "../../src/policy/access/field.js";
import { createTestDb, posts } from "../fixtures/db.js";

// P0.3 / H13: unknown field-rule shapes deny at evaluation and throw at
// startup — a typo'd rule must never silently disable FLAC.
describe("field rules fail closed (H13)", () => {
  it("evaluateFieldRule denies unknown rule shapes", async () => {
    const ctx = { role: "user" };
    expect(await evaluateFieldRule({ roles: ["admin"] } as any, {}, ctx)).toBe(false);
    expect(await evaluateFieldRule(42 as any, {}, ctx)).toBe(false);
    expect(await evaluateFieldRule(null as any, {}, ctx)).toBe(false);
    expect(await evaluateFieldRule([42] as any, {}, ctx)).toBe(false);
  });

  it("evaluateFieldRule denies when the predicate throws", async () => {
    const boom = () => {
      throw new Error("boom");
    };
    expect(await evaluateFieldRule(boom as any, {}, { role: "admin" })).toBe(false);
  });

  it("startup validation throws on an object-shaped read rule", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, getContext: () => ({ role: "user" }) });
    expect(() =>
      app.defineResource({
        name: "posts",
        table: posts,
        validator: z.object({ title: z.string().optional() }),
        public: true,
        fields: { content: { read: { roles: ["admin"] } } },
      } as any)
    ).toThrow(/content/);
  });

  it("startup validation throws on unknown rule keys (typos)", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, getContext: () => ({ role: "user" }) });
    expect(() =>
      app.defineResource({
        name: "posts",
        table: posts,
        validator: z.object({ title: z.string().optional() }),
        public: true,
        fields: { content: { reed: ["admin"] } },
      } as any)
    ).toThrow(/content/);
  });

  it("valid rule shapes still define and enforce", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, getContext: () => ({ role: "user" }) });
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      validator: z.object({ title: z.string().optional() }),
      public: true,
      fields: {
        content: { read: ["admin"], write: false },
        price: { read: true, mask: "***" },
        slug: { read: () => false },
      },
    } as any);
    const row: any = await adapter.insert(posts, { title: "t", content: "s", price: 1, slug: "x" });
    const body: any = await (await resource.request(`/${row.id}`)).json();
    expect(body.data.content).toBeUndefined();
    expect(body.data.slug).toBeUndefined();
    expect(body.data.price).toBe(1);
  });
});
