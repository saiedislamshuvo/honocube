import { describe, it, expect } from "vitest";
import { z } from "zod";
import { sqliteTable, integer, text } from "drizzle-orm/sqlite-core";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";

const invoices = sqliteTable("test_invoices", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  amount: text("amount"), // SQLite decimal = text (exact string)
  status: text("status").default("draft"),
  tenantId: text("tenant_id"),
  deletedAt: text("deleted_at"),
  createdAt: text("created_at"),
  updatedAt: text("updated_at"),
});

describe("filter fail-loud + decimal field", () => {
  const setup = async () => {
    const { adapter, db } = await createTestDb();
    const { defineResource } = createApp({ adapter });
    const resource = defineResource({
      public: true, name: "posts", table: posts,
      methods: ["list", "aggregate"],
      filter: { allow: ["price", "status"] },
      hidden: ["content"],
      validator: z.object({ title: z.string() }),
    } as any);
    await adapter.insert(posts, { title: "A", price: 100, status: "active" });
    await adapter.insert(posts, { title: "B", price: 200, status: "archived" });
    return { adapter, db, defineResource, resource };
  };

  it("unknown filter field/operator/empty/non-allowlisted are 400, never all rows", async () => {
    const { resource } = await setup();
    for (const [url, code] of [
      ["/?nope=1", "INVALID_FILTER"],
      ["/?price__between=1", "INVALID_FILTER_OPERATOR"],
      ["/?status=", "INVALID_FILTER"],
      ["/?title=A", "INVALID_FILTER"], // exists but not in filter.allow
      ["/?sort=nope", "INVALID_SORT"],
      ["/?order=sideways", "INVALID_SORT"],
      ["/?direction=up", "INVALID_PAGINATION"],
    ] as const) {
      const res = await resource.request(url);
      expect(res.status, url).toBe(400);
      expect((await res.json()).error.code, url).toBe(code);
    }
    // Hidden field filter is 403 (cannot probe hidden values).
    const hidden = await resource.request("/?content=x");
    expect(hidden.status).toBe(403);
    // Valid filter still works.
    const ok = await resource.request("/?price__gte=150");
    expect(ok.status).toBe(200);
    expect((await ok.json()).data).toHaveLength(1);
  });

  it("aggregate filters/metrics/groupBy/sort fail loud too", async () => {
    const { resource } = await setup();
    for (const url of [
      "/aggregate?nope=1&metrics=count",
      "/aggregate?price__between=1&metrics=count",
      "/aggregate?metrics=sum",
      "/aggregate?metrics=sum:price:extra:parts",
      "/aggregate?metrics=count&groupBy=status:fortnight",
      "/aggregate?metrics=count&groupBy=status&sort=nope",
      "/aggregate?metrics=count&order=sideways",
    ]) {
      const res = await resource.request(url);
      expect(res.status, url).toBe(400);
    }
    const ok = await resource.request("/aggregate?status=active&metrics=count,sum:price&groupBy=status&sort=status");
    expect(ok.status).toBe(200);
  });

  it("decimal field writes normalize exact strings and reject junk/scale overflow", async () => {
    const { db, defineResource } = await setup();
    await (db as any).run(
      `CREATE TABLE IF NOT EXISTS test_invoices (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, amount TEXT, status TEXT DEFAULT 'draft', tenant_id TEXT, deleted_at TEXT, created_at TEXT, updated_at TEXT)`
    );
    const resource = defineResource({
      public: true, name: "invoices", table: invoices,
      fields: { amount: { type: "decimal", precision: 12, scale: 2 } },
      validator: z.object({ title: z.string(), amount: z.string() }),
    } as any);

    const created = await resource.request("/", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Inv 1", amount: "0019.990" }),
    });
    expect(created.status).toBe(201);
    expect((await created.json()).data.amount).toBe("19.99");

    for (const amount of ["abc", "1.234", "1234567890123"]) {
      const res = await resource.request("/", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Bad", amount }),
      });
      expect(res.status, amount).toBe(400);
      expect((await res.json()).error.code).toBe("INVALID_DECIMAL");
    }
  });
});
