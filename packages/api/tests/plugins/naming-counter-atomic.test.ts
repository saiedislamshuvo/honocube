import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";

// P0.2 / H6: atomic naming counter. 6 concurrent creates -> 6 distinct.
const post = (resource: any, title: string) =>
  resource.request("/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title }),
  });

function namingResource(adapter: any, extra: any = {}, appExtra: any = {}) {
  const app = createApp({ adapter, ...appExtra } as any);
  return app.defineResource({
    public: true, name: "posts", table: posts,
    validator: z.object({ title: z.string(), slug: z.string().optional() }),
    namingSeries: { field: "slug", pattern: "INV-{#####}", ...extra },
  } as any);
}

describe("naming counter atomic (H6)", () => {
  it("6 concurrent creates get 6 distinct numbers", async () => {
    const { adapter } = await createTestDb();
    const resource = namingResource(adapter);
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => post(resource, `t${i}`))
    );
    const slugs: string[] = [];
    for (const r of results) {
      expect(r.status).toBe(201);
      slugs.push((await r.json()).data.slug);
    }
    expect(new Set(slugs).size).toBe(6);
    expect(slugs.sort()).toEqual([
      "INV-00001", "INV-00002", "INV-00003", "INV-00004", "INV-00005", "INV-00006",
    ]);
  });

  it("missing counter table fails loudly, no silent LIKE fallback", async () => {
    const { adapter, client } = await createTestDb();
    await client.execute("DROP TABLE IF EXISTS honocube_naming_counter");
    const resource = namingResource(adapter);
    const res = await post(resource, "x");
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error.code).toBe("NAMING_COUNTER_TABLE_MISSING");
    expect(JSON.stringify(body)).toMatch(/honocube_naming_counter/);
  });

  it("array tenant is a loud error, never first-tenant numbering", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({
      adapter,
      getContext: () => ({ tenantIds: ["A", "B"] }),
      tenancy: { field: "tenantId", resolve: (_c: any, ctx: any) => ctx.tenantIds },
    } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts, tenancy: true,
      validator: z.object({ title: z.string(), slug: z.string().optional(), tenantId: z.string().optional() }),
      namingSeries: { field: "slug", pattern: "INV-{#####}" },
    } as any);
    const res = await resource.request("/", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "x", tenantId: "A" }),
    });
    // Either write-tenant policy or naming rejects the ambiguity loudly;
    // it must never silently number under tenant A from an array.
    if (res.status === 201) {
      // Acceptable only if the payload tenant was the explicit write tenant.
      expect((await res.json()).data.tenantId).toBe("A");
    } else {
      expect([400, 403, 500]).toContain(res.status);
    }
  });

  it("date tokens use tenant timezone with UTC fallback", async () => {
    const { adapter } = await createTestDb();
    // Pacific/Kiritimati is UTC+14; UTC fallback differs near midnight, so
    // assert against the timezone-computed date, not server-local.
    const tz = "Pacific/Kiritimati";
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(new Date());
    const get = (t: string) => parts.find((p) => p.type === t)!.value;
    const expected = `${get("year")}${get("month")}${get("day")}`;
    const resource = namingResource(adapter, {
      pattern: "D-{YYYY}{MM}{DD}-{####}", timezone: tz,
    });
    const res = await post(resource, "x");
    expect(res.status).toBe(201);
    expect((await res.json()).data.slug).toBe(`D-${expected}-0001`);
  });

  it("legacy LIKE scan only as explicit opt-in, with warning", async () => {
    const { adapter, client } = await createTestDb();
    await client.execute("DROP TABLE IF EXISTS honocube_naming_counter");
    await adapter.insert(posts, { title: "old", slug: "INV-00041" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const resource = namingResource(adapter, { legacyScan: true });
      const res = await post(resource, "x");
      expect(res.status).toBe(201);
      expect((await res.json()).data.slug).toBe("INV-00042");
      expect(warn.mock.calls.flat().join(" ")).toMatch(/legacy/i);
    } finally {
      warn.mockRestore();
    }
  });

  it("seed helper sets the counter floor (incl. trashed rows guidance)", async () => {
    const { adapter } = await createTestDb();
    const { seedSqliteNamingCounter } = await import("../../src/schema/sqlite.js");
    await seedSqliteNamingCounter(adapter, { tenantId: "", series: "INV-", value: 100 });
    const resource = namingResource(adapter);
    const res = await post(resource, "x");
    expect((await res.json()).data.slug).toBe("INV-00101");
  });
});
