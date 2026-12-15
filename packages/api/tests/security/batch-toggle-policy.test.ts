import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/core/factory.js";
import { createTestDb, posts, users } from "../fixtures/db.js";

describe("Batch and toggle mutations enforce single-row policy (issue #280)", () => {
  const ownedResource = (app: any) =>
    app.defineResource({
      name: "posts",
      table: posts,
      methods: ["list", "detail", "create", "update", "delete", "batch-update", "batch-delete", "toggle", "batch-toggle"],
      validator: z.object({
        title: z.string().optional(),
        content: z.string().optional(),
        status: z.string().optional(),
        price: z.number().optional(),
      }),
      authorize: (appContext: any, _action: string, record?: any) =>
        !record || record.authorId === appContext.userId,
    });

  it("denies batch-update of rows the caller cannot update individually", async () => {
    const { adapter } = await createTestDb();
    const app = createApp<{ Bindings: Record<string, unknown> }, { userId: number }>({
      adapter,
      getContext: () => ({ userId: 1 }),
    });
    const resource = ownedResource(app);

    await adapter.insert(users, { name: "User 1", email: "u1@example.com" });
    await adapter.insert(users, { name: "User 2", email: "u2@example.com" });
    const mine: any = await adapter.insert(posts, { title: "Mine", authorId: 1 });
    const theirs: any = await adapter.insert(posts, { title: "Theirs", authorId: 2 });

    // Single-row PATCH already denies the other user's row.
    const single = await resource.request(`/${theirs.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Hacked" }),
    });
    expect(single.status).toBe(403);

    // Batch update with the same ID must also be denied.
    const batch = await resource.request("/batch-update", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [theirs.id], data: { title: "Hacked" } }),
    });
    expect(batch.status).toBe(403);

    // Own rows still update.
    const own = await resource.request("/batch-update", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [mine.id], data: { title: "Updated" } }),
    });
    expect(own.status).toBe(200);
    expect((await adapter.findFirst(posts, { where: (cols: any, { eq }: any) => eq(cols.id, mine.id) }))!.title).toBe("Updated");
  });

  it("denies batch-delete of rows the caller cannot delete individually", async () => {
    const { adapter } = await createTestDb();
    const app = createApp<{ Bindings: Record<string, unknown> }, { userId: number }>({
      adapter,
      getContext: () => ({ userId: 1 }),
    });
    const resource = ownedResource(app);

    await adapter.insert(users, { name: "User 1", email: "u1@example.com" });
    await adapter.insert(users, { name: "User 2", email: "u2@example.com" });
    const mine: any = await adapter.insert(posts, { title: "Mine", authorId: 1 });
    const theirs: any = await adapter.insert(posts, { title: "Theirs", authorId: 2 });

    const batch = await resource.request("/batch-delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [theirs.id] }),
    });
    expect(batch.status).toBe(403);
    expect(await adapter.findFirst(posts, { where: (cols: any, { eq }: any) => eq(cols.id, theirs.id) })).toBeTruthy();

    const own = await resource.request("/batch-delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [mine.id] }),
    });
    expect(own.status).toBe(200);
  });

  it("rejects batch-update and batch-delete on workflow-locked documents", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      methods: ["list", "detail", "create", "update", "delete", "batch-update", "batch-delete", "toggle", "batch-toggle"],
      validator: z.object({
        title: z.string().optional(),
        status: z.string().optional(),
      }),
      workflow: {
        field: "status",
        initial: "draft",
        editableStates: ["draft"],
        transitions: [{ from: "draft", to: "approved" }],
      },
    });

    const locked: any = await adapter.insert(posts, { title: "Locked", status: "approved" });

    // Single-row PATCH is already locked.
    const single = await resource.request(`/${locked.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Hacked" }),
    });
    expect(single.status).toBe(403);

    const batch = await resource.request("/batch-update", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [locked.id], data: { title: "Hacked" } }),
    });
    expect(batch.status).toBe(403);

    const del = await resource.request("/batch-delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [locked.id] }),
    });
    expect(del.status).toBe(403);
  });

  it("rejects toggle on workflow-locked documents and disallowed fields", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      methods: ["list", "detail", "create", "update", "delete", "toggle", "batch-toggle"],
      validator: z.object({
        title: z.string().optional(),
        content: z.string().optional(),
        status: z.string().optional(),
        price: z.number().optional(),
      }),
      fields: {
        content: { write: false },
      },
      workflow: {
        field: "status",
        initial: "draft",
        editableStates: ["draft"],
        transitions: [{ from: "draft", to: "approved" }],
      },
    });

    const locked: any = await adapter.insert(posts, { title: "Locked", status: "approved", price: 0, content: "secret" });

    // Locked document cannot be toggled.
    const lockedToggle = await resource.request(`/${locked.id}/toggle/price`, { method: "POST" });
    expect(lockedToggle.status).toBe(403);

    // FLAC-denied field cannot be toggled even on an editable document.
    const editable: any = await adapter.insert(posts, { title: "Editable", status: "draft", price: 0, content: "secret" });
    const deniedField = await resource.request(`/${editable.id}/toggle/content`, { method: "POST" });
    expect(deniedField.status).toBe(403);

    // An allowed field still toggles on an editable document.
    const ok = await resource.request(`/${editable.id}/toggle/price`, { method: "POST" });
    expect(ok.status).toBe(200);
  });

  it("rejects batch-toggle on locked documents and uses write tenancy", async () => {
    const { adapter } = await createTestDb();
    let tenant = "tenant-A";
    const app = createApp<{ Bindings: Record<string, unknown> }, { tenantId: string }>({
      adapter,
      getContext: () => ({ tenantId: tenant }),
      tenancy: {
        field: "tenantId",
        resolve: (_c: any, appContext: any) => appContext.tenantId,
      },
    });
    const resource = app.defineResource({
      name: "posts",
      table: posts,
      methods: ["list", "detail", "create", "update", "delete", "toggle", "batch-toggle"],
      validator: z.object({
        title: z.string().optional(),
        status: z.string().optional(),
        tenantId: z.string().optional(),
        price: z.number().optional(),
      }),
      workflow: {
        field: "status",
        initial: "draft",
        editableStates: ["draft"],
        transitions: [{ from: "draft", to: "approved" }],
      },
    });

    const locked: any = await adapter.insert(posts, { title: "Locked", status: "approved", price: 0, tenantId: "tenant-A" });
    const own: any = await adapter.insert(posts, { title: "Own", status: "draft", price: 0, tenantId: "tenant-A" });
    const foreign: any = await adapter.insert(posts, { title: "Foreign", status: "draft", price: 0, tenantId: "tenant-B" });

    const lockedRes = await resource.request("/batch-toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [locked.id], field: "price" }),
    });
    expect(lockedRes.status).toBe(403);

    // A foreign-tenant row is not toggled (write tenancy), and own rows still are.
    const batchRes = await resource.request("/batch-toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [own.id, foreign.id], field: "price" }),
    });
    expect(batchRes.status).toBe(200);
    const body: any = await batchRes.json();
    expect(body.count).toBe(1);
    expect((await adapter.findFirst(posts, { where: (cols: any, { eq }: any) => eq(cols.id, own.id) }))!.price).toBe(1);
    expect((await adapter.findFirst(posts, { where: (cols: any, { eq }: any) => eq(cols.id, foreign.id) }))!.price).toBe(0);
    expect((await adapter.findFirst(posts, { where: (cols: any, { eq }: any) => eq(cols.id, locked.id) }))!.price).toBe(0);
    tenant = "tenant-A";
  });
});
