import { describe, it, expect } from "vitest";
import { z } from "zod";
import { sqliteTable, integer, text } from "drizzle-orm/sqlite-core";
import { createApp } from "../../src/core/factory.js";
import { createDrizzleAdapter } from "../../src/adapters/drizzle.js";
import { createTestDb, posts } from "../fixtures/db.js";

// P0.6 D1 loud error: D1 batches atomically but has no interactive
// transaction (P0.2 capabilities), so a nested create without a
// client-generated id cannot be atomic. It must refuse BEFORE any
// write — no partial parent, no naming-series number consumed — with
// guidance; a client UUID takes the one-batch path and succeeds.
const docs = sqliteTable("docs", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  slug: text("slug"),
});
const lines = sqliteTable("lines", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  docId: text("doc_id").notNull(),
  body: text("body").notNull(),
});

const json = (body: any) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/** libSQL-backed adapter presenting D1 capabilities; transaction() is a trap. */
function d1Like(adapter: any, onTransaction: () => void) {
  return new Proxy(adapter, {
    get(t: any, p: string) {
      if (p === "capabilities") {
        return () => ({
          dialect: "sqlite", driver: "d1", batch: true,
          interactiveTransaction: false, returning: true,
        });
      }
      if (p === "transaction") {
        return async () => {
          onTransaction();
          throw new Error("transaction() must not be called on D1");
        };
      }
      const v = t[p];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}

async function setup() {
  const { adapter, client, db } = await createTestDb();
  await client.execute(
    "CREATE TABLE docs (id TEXT PRIMARY KEY, title TEXT NOT NULL, slug TEXT)"
  );
  await client.execute(
    "CREATE TABLE lines (id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT NOT NULL, body TEXT NOT NULL)"
  );
  let txCalls = 0;
  let hookRan = false;
  const app = createApp({ adapter: d1Like(adapter, () => txCalls++) } as any);
  const resource = app.defineResource({
    public: true, name: "docs", table: docs,
    validator: z.object({
      id: z.string().optional(),
      title: z.string(),
      slug: z.string().optional(),
    }),
    namingSeries: { field: "slug", pattern: "INV-{#####}" },
    relations: {
      many: [{
        name: "lines", table: lines, foreignKey: "docId", referenceKey: "id",
        schema: z.object({ body: z.string() }),
      }],
    },
    methods: ["create", "list"],
    hooks: { beforeCreate: async () => { hookRan = true; } },
  } as any);
  return { adapter, client, db, resource, txCalls: () => txCalls, hookRan: () => hookRan };
}

describe("D1 nested transaction (P0.6)", () => {
  it("adapter declares driver d1 with interactiveTransaction false and refuses transaction()", async () => {
    const { db } = await createTestDb();
    const adapter: any = createDrizzleAdapter(db, { dialect: "sqlite", driver: "d1" });
    expect(adapter.capabilities()).toMatchObject({
      driver: "d1", batch: true, interactiveTransaction: false,
    });
    await expect(adapter.transaction(async () => {})).rejects.toThrow(
      /INTERACTIVE_TRANSACTION_UNSUPPORTED/
    );
  });

  it("nested create without client id refuses before any write; counter unconsumed", async () => {
    const { adapter, client, resource, txCalls, hookRan } = await setup();

    const res = await resource.request("/", json({
      title: "Invoice",
      lines: [{ body: "a" }, { body: "b" }],
    }));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error.code).toBe("D1_NESTED_TRANSACTION_UNSUPPORTED");
    expect(body.error.message).toMatch(/client-generated UUID/);
    expect(body.error.message).toMatch(/split/);
    expect(body.error.message).toMatch(/libSQL/);

    // No partial write, no hook, no fake transaction.
    expect(await adapter.findMany(docs, {})).toHaveLength(0);
    expect(await adapter.findMany(lines, {})).toHaveLength(0);
    expect(hookRan()).toBe(false);
    expect(txCalls()).toBe(0);
    const counter = await client.execute(
      "SELECT value FROM honocube_naming_counter"
    );
    expect(counter.rows).toHaveLength(0);
  });

  it("client-UUID nested create succeeds as one batch and gets the first series number", async () => {
    const { adapter, resource, txCalls } = await setup();
    const id = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";

    // Refused attempt first: must not consume INV-00001.
    const refused = await resource.request("/", json({
      title: "Invoice", lines: [{ body: "a" }],
    }));
    expect(refused.status).toBe(500);

    const res = await resource.request("/", json({
      id, title: "Invoice",
      lines: [{ body: "a" }, { body: "b" }],
    }));
    expect(res.status).toBe(201);
    const created = (await res.json()).data;
    expect(created.id).toBe(id);
    expect(created.slug).toBe("INV-00001");

    const savedLines = await adapter.findMany(lines, {
      where: (c: any, { eq }: any) => eq(c.docId, id),
    });
    expect(savedLines).toHaveLength(2);
    expect(txCalls()).toBe(0);
  });

  it("plain (non-nested) create without client id still works on D1", async () => {
    const { adapter } = await createTestDb();
    let txCalls = 0;
    const app = createApp({ adapter: d1Like(adapter, () => txCalls++) } as any);
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
      validator: z.object({ title: z.string() }),
      methods: ["create"],
    } as any);
    const res = await resource.request("/", json({ title: "hello" }));
    expect(res.status).toBe(201);
    expect((await res.json()).data.title).toBe("hello");
    expect(txCalls).toBe(0);
  });
});
