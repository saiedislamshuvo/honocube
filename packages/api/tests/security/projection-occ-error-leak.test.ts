import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts, users } from "../fixtures/db.js";

// P0.3 / C2 + H18: OCC errors must never embed the raw record, and
// authorization runs before precondition checks. Denied-role callers get
// the same answer for existing and missing ids; row-authorize failures
// answer 404, not 403.
describe("projection: OCC error leak + existence oracle (C2/H18)", () => {
  const validator = z.object({
    title: z.string().optional(),
    content: z.string().optional(),
    version: z.number().optional(),
  });

  async function setup() {
    const { adapter } = await createTestDb();
    let role = "admin";
    const app = createApp({
      adapter,
      getContext: () => ({ role }),
    });
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      validator,
      versionControl: true,
      hidden: ["content"],
      roles: {
        list: ["admin", "user"],
        detail: ["admin"],
        create: ["admin"],
        update: ["admin"],
        delete: ["admin"],
        "batch-update": ["admin"],
      },
    } as any);
    const row: any = await adapter.insert(posts, {
      title: "hello",
      content: "TOPSECRET",
      version: 3,
    });
    return { adapter, resource, row, setRole: (r: string) => (role = r) };
  }

  const json = (method: string, body: any, headers: any = {}) => ({
    method,
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

  it("denied-role PATCH with wrong If-Match gets 403, never the record", async () => {
    const { resource, row, setRole } = await setup();
    setRole("user");
    const res = await resource.request(`/${row.id}`, json("PATCH", { title: "x" }, { "If-Match": 'W/"1"' }));
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("TOPSECRET");
    const missing = await resource.request(`/99999`, json("PATCH", { title: "x" }, { "If-Match": 'W/"1"' }));
    expect(missing.status).toBe(403);
  });

  it("authorized PATCH with wrong If-Match gets 412 with versions only", async () => {
    const { resource, row } = await setup();
    const res = await resource.request(`/${row.id}`, json("PATCH", { title: "x" }, { "If-Match": 'W/"1"' }));
    expect(res.status).toBe(412);
    const body: any = await res.json();
    expect(body.error.details.currentVersion).toBe(3);
    expect(body.error.details.expectedVersion).toBe(1);
    expect(body.error.details.currentRecord).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("TOPSECRET");
  });

  it("payload-version mismatch gets 409 with versions only", async () => {
    const { resource, row } = await setup();
    const res = await resource.request(`/${row.id}`, json("PATCH", { title: "x", version: 1 }));
    expect(res.status).toBe(409);
    const body: any = await res.json();
    expect(body.error.details.currentRecord).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("TOPSECRET");
  });

  it("denied-role DELETE with wrong If-Match gets 403 for existing and missing ids", async () => {
    const { resource, row, setRole } = await setup();
    setRole("user");
    const res = await resource.request(`/${row.id}`, { method: "DELETE", headers: { "If-Match": 'W/"1"' } });
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("TOPSECRET");
    const missing = await resource.request(`/99999`, { method: "DELETE", headers: { "If-Match": 'W/"1"' } });
    expect(missing.status).toBe(403);
  });

  it("denied-role detail gets 403 for existing and missing ids alike", async () => {
    const { resource, row, setRole } = await setup();
    setRole("user");
    expect((await resource.request(`/${row.id}`)).status).toBe(403);
    expect((await resource.request(`/99999`)).status).toBe(403);
  });

  it("row-authorize failure answers 404 on detail and update", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, getContext: () => ({ role: "user", userId: 7 }) });
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      validator,
      versionControl: true,
      hidden: ["content"],
      authorize: (_ctx: any, _action: string, record?: any) =>
        record === undefined ? true : record.authorId === 7,
    } as any);
    await adapter.insert(users, { id: 7, name: "me", email: "me@x.com" });
    await adapter.insert(users, { id: 8, name: "them", email: "them@x.com" });
    const mine: any = await adapter.insert(posts, { title: "mine", content: "s", authorId: 7, version: 1 });
    const theirs: any = await adapter.insert(posts, { title: "theirs", content: "TOPSECRET", authorId: 8, version: 1 });

    expect((await resource.request(`/${mine.id}`)).status).toBe(200);
    const deniedDetail = await resource.request(`/${theirs.id}`);
    expect(deniedDetail.status).toBe(404);
    expect(await deniedDetail.text()).not.toContain("TOPSECRET");

    const deniedUpdate = await resource.request(
      `/${theirs.id}`,
      json("PATCH", { title: "x" }, { "If-Match": 'W/"99"' })
    );
    expect(deniedUpdate.status).toBe(404);
    expect(await deniedUpdate.text()).not.toContain("TOPSECRET");
  });

  it("batch-update row-authorize failure answers 404, not 403", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter, getContext: () => ({ role: "user", userId: 7 }) });
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      validator,
      methods: ["list", "detail", "create", "update", "delete", "batch-update"],
      authorize: (_ctx: any, _action: string, record?: any) =>
        record === undefined ? true : record.authorId === 7,
    } as any);
    await adapter.insert(users, { id: 8, name: "them", email: "them@x.com" });
    const theirs: any = await adapter.insert(posts, { title: "theirs", authorId: 8, version: 1 });
    const res = await resource.request(
      `/batch-update`,
      json("PATCH", { ids: [theirs.id], data: { title: "x" } })
    );
    expect(res.status).toBe(404);
  });
});
