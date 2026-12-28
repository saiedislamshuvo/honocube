import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts, comments } from "../fixtures/db.js";
import { createImportPlugin, defineImport } from "../../../import/src/index.js";

/**
 * P1: kernel-managed fields are system-only on every write surface.
 * `deletedAt` (softDelete), `version` (versionControl), `createdAt`/
 * `updatedAt` (timestamps) and `hidden` fields must never be
 * mass-assigned from a client payload — with or without a validator,
 * and not via a validator transform. A before-hook (trusted server
 * code) may set a `hidden` field — that is server generation — but
 * never the other system fields. The version field on
 * an update is the expected-version OCC input: checked, then
 * overwritten with the next version.
 */
describe("system-only fields (mass assignment)", () => {
  const json = (body: any, method = "POST") => ({
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const SPOOF = {
    deletedAt: "2000-01-01T00:00:00.000Z",
    version: 999,
    createdAt: "2000-01-01T00:00:00.000Z",
    updatedAt: "2000-01-01T00:00:00.000Z",
    price: 424242, // hidden
  };
  const config = (extra: any = {}) => ({
    public: true,
    name: "posts",
    table: posts,
    softDelete: "deletedAt",
    versionControl: true,
    timestamps: true,
    hidden: ["price"],
    ...extra,
  });
  const rowByTitle = async (adapter: any, title: string) =>
    adapter.findFirst(posts, { where: (c: any, { eq }: any) => eq(c.title, title) });
  const expectNotSpoofed = (row: any) => {
    expect(row.deletedAt).toBeNull();
    expect(row.version).not.toBe(999);
    expect(String(row.createdAt)).not.toContain("2000-01-01");
    expect(String(row.updatedAt)).not.toContain("2000-01-01");
    expect(row.price).not.toBe(424242);
  };

  it("create without a validator strips every system field", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource(config() as any);

    const res = await resource.request("/", json({ title: "a", ...SPOOF }));
    expect(res.status).toBe(201);
    const row = await rowByTitle(adapter, "a");
    expectNotSpoofed(row);
    expect(row.version).toBe(1); // column default, not the client's 999
    expect(row.price).toBeNull();
  });

  it("create with a validator naming the fields, plus a hook reintroducing them, strips all but hidden", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource(config({
      validator: z.object({
        title: z.string(),
        deletedAt: z.string().optional(),
        version: z.number().optional(),
        createdAt: z.string().optional(),
        updatedAt: z.string().optional(),
        price: z.number().optional(),
      }),
      hooks: {
        beforeCreate: (data: any) => ({ ...data, ...SPOOF }),
      },
    }) as any);

    const res = await resource.request("/", json({ title: "b", ...SPOOF }));
    expect(res.status).toBe(201);
    const row = await rowByTitle(adapter, "b");
    // deletedAt/version/timestamps: stripped even from the hook.
    expect(row.deletedAt).toBeNull();
    expect(row.version).not.toBe(999);
    expect(String(row.createdAt)).not.toContain("2000-01-01");
    // hidden price: the hook is trusted server code generating it;
    // the client's identical value was stripped before the hook ran.
    expect(row.price).toBe(424242);
  });

  it("update: version is OCC input only; deletedAt/createdAt/hidden cannot be set", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource(config() as any);
    const seed: any = await adapter.insert(posts, {
      title: "c", price: 5, version: 3, createdAt: "2020-05-05T00:00:00.000Z",
    });

    const res = await resource.request(
      `/${seed.id}`,
      json({ title: "c2", ...SPOOF, version: 3 }, "PATCH")
    );
    expect(res.status).toBe(200);
    const row = await rowByTitle(adapter, "c2");
    expect(row.version).toBe(4); // bumped from stored, never client-written
    expect(row.deletedAt).toBeNull();
    expect(row.createdAt).toBe("2020-05-05T00:00:00.000Z");
    expect(row.price).toBe(5);
  });

  it("batch-create and batch-update strip system fields", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource(config({
      methods: ["batch-create", "batch-update"],
    }) as any);

    const created = await resource.request("/batch-create", json({
      items: [{ title: "d1", ...SPOOF }, { title: "d2", ...SPOOF }],
    }));
    expect(created.status).toBe(201);
    expectNotSpoofed(await rowByTitle(adapter, "d1"));
    expectNotSpoofed(await rowByTitle(adapter, "d2"));

    const seed: any = await adapter.insert(posts, { title: "d3", price: 7, version: 2 });
    const updated = await resource.request("/batch-update", json(
      { ids: [seed.id], data: { title: "d3x", ...SPOOF } }, "PATCH"
    ));
    expect(updated.status).toBe(200);
    const row = await rowByTitle(adapter, "d3x");
    expect(row.version).toBe(3);
    expect(row.deletedAt).toBeNull();
    expect(row.price).toBe(7);
  });

  it("import create and update rows strip system fields", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, plugins: [createImportPlugin({ imports: [defineImport({ name: "posts-import", sheets: [{ resource: "posts", lookupBy: "slug" }] })] })] } as any);
    const resource = app.defineResource(config({
      methods: ["create", "update", "import"],

    }) as any);
    await adapter.insert(posts, { title: "old", slug: "s1", price: 9, version: 4 });

    const res = await resource.request("/import", json({
      rows: [
        { title: "new", slug: "s2", ...SPOOF },
        { title: "old2", slug: "s1", ...SPOOF, version: 4 }, // echoed OCC input
      ],
    }));
    expect(res.status).toBe(200);
    expectNotSpoofed(await rowByTitle(adapter, "new"));
    const updated = await rowByTitle(adapter, "old2");
    expect(updated.version).toBe(5);
    expect(updated.deletedAt).toBeNull();
    expect(updated.price).toBe(9);
  });

  it("restore ignores a spoofed body and bumps the stored version", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource(config({
      methods: ["list", "detail", "create", "delete", "restore"],
    }) as any);
    const seed: any = await adapter.insert(posts, {
      title: "e", price: 11, version: 6, deletedAt: new Date().toISOString(),
    });

    const res = await resource.request(`/${seed.id}/restore`, json({ ...SPOOF }));
    expect(res.status).toBe(200);
    const row = await rowByTitle(adapter, "e");
    expect(row.deletedAt).toBeNull();
    expect(row.version).toBe(7);
    expect(row.price).toBe(11);
  });

  it("nested relation children cannot mass-assign relation-hidden fields", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource(config({
      relations: {
        many: [{
          name: "comments", table: comments, foreignKey: "postId",
          hidden: ["createdAt"],
          schema: z.object({
            author: z.string(), content: z.string(),
            createdAt: z.string().optional(),
          }),
        }],
      },
    }) as any);

    const res = await resource.request("/", json({
      title: "f",
      comments: [{ author: "a", content: "hi", createdAt: "2000-01-01T00:00:00.000Z" }],
    }));
    expect(res.status).toBe(201);
    const children: any[] = await adapter.findMany(comments, { where: () => undefined });
    expect(children).toHaveLength(1);
    expect(children[0].author).toBe("a");
    expect(children[0].content).toBe("hi");
    expect(String(children[0].createdAt)).not.toContain("2000-01-01");
  });

  it("unmanaged version/createdAt columns stay ordinary business fields", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    // No versionControl / timestamps / softDelete: the kernel does not
    // manage these columns, so it does not strip them.
    const resource = app.defineResource({
      public: true, name: "posts", table: posts,
    } as any);

    const res = await resource.request("/", json({
      title: "g", version: 42, createdAt: "2001-02-03T00:00:00.000Z",
    }));
    expect(res.status).toBe(201);
    const row = await rowByTitle(adapter, "g");
    expect(row.version).toBe(42);
    expect(row.createdAt).toBe("2001-02-03T00:00:00.000Z");
  });
});
