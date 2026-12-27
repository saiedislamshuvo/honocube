import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { sqliteTable, integer, text } from "drizzle-orm/sqlite-core";
import { createApp } from "../../src/config/factory.js";
import { normalizeWriteResult, isWritePacket } from "../../src/data/base.js";
import { createTestDb, users, posts } from "../fixtures/db.js";

const transfers = sqliteTable("data_transfers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind").notNull(),
  rowCount: integer("row_count").default(0),
  changes: integer("changes").default(0),
  tenantId: text("tenant_id"),
});

const apiKeys = sqliteTable("api_keys", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  keyHash: text("key_hash").notNull(),
  tenantId: text("tenant_id"),
  deletedAt: text("deleted_at"),
  createdAt: text("created_at"),
  updatedAt: text("updated_at"),
});

describe("adapter insert-null + hidden secret warning", () => {
  it("RETURNING row with rowCount/changes columns is a record, not a packet", () => {
    const row = { id: 1, kind: "import", rowCount: 5, changes: 2 };
    expect(isWritePacket(row)).toBe(false);
    expect(normalizeWriteResult([row])).toEqual({ record: row, affectedRows: 1 });
    expect(isWritePacket({ affectedRows: 1, insertId: 3 })).toBe(true);
    expect(isWritePacket({ rowCount: 1, rows: [row] })).toBe(true);
  });

  it("adapter.insert returns the row for a rowCount-column table", async () => {
    const { adapter, db } = await createTestDb();
    const { sql } = await import("drizzle-orm");
    await db.run(sql`CREATE TABLE data_transfers (id integer primary key autoincrement, kind text not null, row_count integer default 0, changes integer default 0, tenant_id text)`);
    const row: any = await adapter.insert(transfers, { kind: "import", rowCount: 7 });
    expect(row).toMatchObject({ kind: "import", rowCount: 7 });
    expect(row.id).toBeGreaterThan(0);
    const updated: any = await adapter.update(transfers, row.id, { rowCount: 9 });
    expect(updated.rowCount).toBe(9);
  });

  it("warns at startup when secret-looking field is not hidden; silent when hidden", async () => {
    const { adapter } = await createTestDb();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const app = createApp({ adapter });
      app.defineResource({ name: "api-keys", table: apiKeys, public: true,
        validator: z.object({ name: z.string(), keyHash: z.string() }) } as any);
      expect(warn.mock.calls.flat().join(" ")).toContain("keyHash");
      warn.mockClear();
      app.defineResource({ name: "api-keys-hidden", table: apiKeys, public: true,
        hidden: ["keyHash"],
        validator: z.object({ name: z.string(), keyHash: z.string() }) } as any);
      expect(warn.mock.calls.flat().join(" ")).not.toContain("keyHash");
    } finally { warn.mockRestore(); }
  });

  it("hidden leak matrix: create/list/detail/update/relations never expose keyHash", async () => {
    const { adapter, db } = await createTestDb();
    const { sql } = await import("drizzle-orm");
    await db.run(sql`CREATE TABLE api_keys (id integer primary key autoincrement, name text not null, key_hash text, tenant_id text, deleted_at text, created_at text, updated_at text)`);
    const app = createApp({ adapter });
    const resource = app.defineResource({ name: "api-keys", table: apiKeys, public: true,
      hidden: ["keyHash"],
      validator: z.object({ name: z.string() }) } as any);
    const created = await resource.request("/", { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "k1" }) });
    const createdBody = await created.json();
    expect(created.status, JSON.stringify(createdBody)).toBe(201);
    expect(JSON.stringify(createdBody)).not.toContain("hash-secret-value");
    await adapter.update(apiKeys, createdBody.data.id, { keyHash: "hash-secret-value" });
    for (const res of [
      await resource.request("/"),
      await resource.request(`/${createdBody.data.id}`),
      await resource.request(`/${createdBody.data.id}`, { method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "k2" }) }),
    ]) {
      expect(JSON.stringify(await res.json())).not.toContain("hash-secret-value");
    }
    // relations: posts with author relation, author email hidden via relation config
    await adapter.insert(users, { name: "A", email: "hidden-email@x.com" });
    const post: any = await adapter.insert(posts, { title: "t", authorId: 1 });
    const postsResource = app.defineResource({ name: "posts", table: posts, public: true,
      validator: z.object({ title: z.string() }),
      relations: { author: { table: users, foreignKey: "authorId", type: "belongsTo", hidden: ["email"] } },
    } as any);
    const detail = await postsResource.request(`/${post.id}?with=author`);
    expect(JSON.stringify(await detail.json())).not.toContain("hidden-email@x.com");
  });
});
