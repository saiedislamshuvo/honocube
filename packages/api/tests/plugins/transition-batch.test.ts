import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";

/**
 * Epic #384 phase 5: named workflow transition endpoint + batch family
 * (batch-create, per-row batch-update, batch-transition), maxBatchSize,
 * and direct-status rejection on PATCH/batch-update.
 */

const json = { headers: { "content-type": "application/json" } };
const validator = z.object({
  title: z.string().optional(),
  status: z.string().optional(),
  price: z.number().optional(),
});

function workflowResource(app: any, extra: any = {}) {
  return app.defineResource({
    public: true,
    name: "posts",
    table: posts,
    validator,
    methods: [
      "list", "detail", "create", "update", "delete",
      "transition", "batch-create", "batch-update", "batch-delete", "batch-transition",
    ],
    workflow: {
      field: "status",
      initial: "draft",
      states: {
        draft: { editable: true },
        submitted: { editable: false },
        approved: { editable: false },
        rejected: { editable: true },
      },
      actions: {
        submit: { from: "draft", to: "submitted" },
        approve: { from: "submitted", to: "approved", roles: ["manager"] },
        "force-approve": { from: ["draft", "submitted"], to: "approved", roles: ["admin"] },
        reject: { from: "submitted", to: "rejected", requireReason: true },
      },
    },
    ...extra,
  });
}

describe("workflow transition endpoint (phase 5)", () => {
  it("executes named actions; approve vs force-approve are distinct identities", async () => {
    const { adapter } = await createTestDb();
    const roles = ["admin"];
    const app = createApp({
      adapter,
      getContext: async () => ({ user: { id: 1, roles } }),
      auth: { getRoles: async (ctx: any) => ctx.user.roles },
    } as any);
    const resource = workflowResource(app);
    const seed: any = await adapter.insert(posts, { title: "PO", status: "draft" });

    // approve is not valid from draft (409), force-approve is.
    const bad = await resource.request(`/${seed.id}/transition`, {
      method: "POST", ...json, body: JSON.stringify({ action: "approve" }),
    });
    expect(bad.status).toBe(409);

    const ok = await resource.request(`/${seed.id}/transition`, {
      method: "POST", ...json,
      body: JSON.stringify({ action: "force-approve", expectedState: "draft" }),
    });
    expect(ok.status).toBe(200);
    const data = await ok.json();
    expect(data.data.status).toBe("approved");
    expect(data.data.allowedActions).toEqual([]);
  });

  it("enforces per-action roles, requireReason, unknown action, and no field edits", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({
      adapter,
      getContext: async () => ({ user: { id: 1, roles: ["clerk"] } }),
      auth: { getRoles: async (ctx: any) => ctx.user.roles },
    } as any);
    const resource = workflowResource(app);
    const seed: any = await adapter.insert(posts, { title: "PO", status: "submitted" });

    const forbidden = await resource.request(`/${seed.id}/transition`, {
      method: "POST", ...json, body: JSON.stringify({ action: "approve" }),
    });
    expect(forbidden.status).toBe(403);

    const noReason = await resource.request(`/${seed.id}/transition`, {
      method: "POST", ...json, body: JSON.stringify({ action: "reject" }),
    });
    expect(noReason.status).toBe(400);
    expect((await noReason.json()).error.code).toBe("WORKFLOW_REASON_REQUIRED");

    const unknown = await resource.request(`/${seed.id}/transition`, {
      method: "POST", ...json, body: JSON.stringify({ action: "explode" }),
    });
    expect(unknown.status).toBe(400);
    expect((await unknown.json()).error.code).toBe("UNKNOWN_WORKFLOW_ACTION");

    const edit = await resource.request(`/${seed.id}/transition`, {
      method: "POST", ...json, body: JSON.stringify({ action: "reject", reason: "no", title: "x" }),
    });
    expect(edit.status).toBe(400);

    const ok = await resource.request(`/${seed.id}/transition`, {
      method: "POST", ...json, body: JSON.stringify({ action: "reject", reason: "incomplete" }),
    });
    expect(ok.status).toBe(200);
    expect((await ok.json()).data.status).toBe("rejected");
  });

  it("expectedState mismatch and stale state answer 409", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = workflowResource(app);
    const seed: any = await adapter.insert(posts, { title: "PO", status: "draft" });

    const stale = await resource.request(`/${seed.id}/transition`, {
      method: "POST", ...json,
      body: JSON.stringify({ action: "submit", expectedState: "submitted" }),
    });
    expect(stale.status).toBe(409);
    expect((await stale.json()).error.code).toBe("WORKFLOW_STATE_CHANGED");
  });

  it("detail returns server-computed allowedActions; PATCH status write is rejected", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({
      adapter,
      getContext: async () => ({ user: { id: 1, roles: ["manager"] } }),
      auth: { getRoles: async (ctx: any) => ctx.user.roles },
    } as any);
    const resource = workflowResource(app);
    const seed: any = await adapter.insert(posts, { title: "PO", status: "submitted" });

    const detail = await resource.request(`/${seed.id}`);
    expect(detail.status).toBe(200);
    const data = await detail.json();
    expect(data.data.allowedActions.sort()).toEqual(["approve", "reject"]);

    const patch = await resource.request(`/${seed.id}`, {
      method: "PATCH", ...json, body: JSON.stringify({ status: "approved" }),
    });
    expect(patch.status).toBe(403);
    expect((await patch.json()).error.code).toBe("WORKFLOW_STATUS_FORBIDDEN");

    const batchPatch = await resource.request("/batch-update", {
      method: "PATCH", ...json,
      body: JSON.stringify({ ids: [seed.id], data: { status: "approved" } }),
    });
    expect(batchPatch.status).toBe(403);
  });

  it("afterTransition receives the written record", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const seen: any[] = [];
    const resource = workflowResource(app, {
      workflow: {
        field: "status",
        initial: "draft",
        actions: { submit: { from: "draft", to: "submitted" } },
        hooks: {
          afterTransition: async (t: any, record: any) => { seen.push({ t, record }); },
        },
      },
    });
    const seed: any = await adapter.insert(posts, { title: "PO", status: "draft" });
    const res = await resource.request(`/${seed.id}/transition`, {
      method: "POST", ...json, body: JSON.stringify({ action: "submit" }),
    });
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0].record.id).toBe(seed.id);
    expect(seen[0].record.status).toBe("submitted");
    expect(seen[0].t.action).toBe("submit");
  });
});

describe("batch family (phase 5)", () => {
  it("batch-create is atomic and returns created records", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = workflowResource(app);

    const ok = await resource.request("/batch-create", {
      method: "POST", ...json,
      body: JSON.stringify({ items: [{ title: "A" }, { title: "B", status: "approved" }] }),
    });
    expect(ok.status).toBe(201);
    const data = await ok.json();
    expect(data.created).toBe(2);
    expect(data.data.map((r: any) => r.title)).toEqual(["A", "B"]);
    // Workflow initial state forced even in batch-create.
    expect(data.data[1].status).toBe("draft");

    const bad = await resource.request("/batch-create", {
      method: "POST", ...json,
      body: JSON.stringify({ items: [{ title: "C" }, { title: 42 }] }),
    });
    expect(bad.status).toBe(400);
    const list = await (await resource.request("/?limit=100")).json();
    expect(list.data.map((r: any) => r.title).sort()).toEqual(["A", "B"]);
  });

  it("batch-update per-row mode applies different data per record atomically", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = workflowResource(app);
    const p1: any = await adapter.insert(posts, { title: "P1", status: "draft", price: 1 });
    const p2: any = await adapter.insert(posts, { title: "P2", status: "draft", price: 2 });

    const res = await resource.request("/batch-update", {
      method: "PATCH", ...json,
      body: JSON.stringify({
        items: [
          { id: p1.id, data: { price: 10 } },
          { id: p2.id, data: { price: 20, title: "P2x" } },
        ],
      }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.updated).toBe(2);
    expect(data.data.map((r: any) => r.price)).toEqual([10, 20]);

    // One bad id fails the whole batch, nothing written.
    const bad = await resource.request("/batch-update", {
      method: "PATCH", ...json,
      body: JSON.stringify({
        items: [
          { id: p1.id, data: { price: 99 } },
          { id: 99999, data: { price: 99 } },
        ],
      }),
    });
    expect(bad.status).toBe(404);
    const after: any = await adapter.findFirst(posts, { where: (c: any, { eq }: any) => eq(c.id, p1.id) });
    expect(after.price).toBe(10);
  });

  it("batch-transition applies action to all or none", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = workflowResource(app);
    const p1: any = await adapter.insert(posts, { title: "P1", status: "draft" });
    const p2: any = await adapter.insert(posts, { title: "P2", status: "draft" });
    const p3: any = await adapter.insert(posts, { title: "P3", status: "approved" });

    const ok = await resource.request("/batch-transition", {
      method: "POST", ...json,
      body: JSON.stringify({ ids: [p1.id, p2.id], action: "submit" }),
    });
    expect(ok.status).toBe(200);
    const data = await ok.json();
    expect(data.transitioned).toBe(2);
    expect(data.data.every((r: any) => r.status === "submitted")).toBe(true);

    const bad = await resource.request("/batch-transition", {
      method: "POST", ...json,
      body: JSON.stringify({ ids: [p1.id, p3.id], action: "submit" }),
    });
    expect(bad.status).toBe(409);
  });

  it("maxBatchSize bounds every batch route", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = workflowResource(app, { maxBatchSize: 2 });
    const items = [{ title: "A" }, { title: "B" }, { title: "C" }];

    const create = await resource.request("/batch-create", {
      method: "POST", ...json, body: JSON.stringify({ items }),
    });
    expect(create.status).toBe(400);
    expect((await create.json()).error.code).toBe("BATCH_TOO_LARGE");

    const del = await resource.request("/batch-delete", {
      method: "POST", ...json, body: JSON.stringify({ ids: [1, 2, 3] }),
    });
    expect(del.status).toBe(400);

    const upd = await resource.request("/batch-update", {
      method: "PATCH", ...json, body: JSON.stringify({ ids: [1, 2, 3], data: { price: 1 } }),
    });
    expect(upd.status).toBe(400);

    const trans = await resource.request("/batch-transition", {
      method: "POST", ...json, body: JSON.stringify({ ids: [1, 2, 3], action: "submit" }),
    });
    expect(trans.status).toBe(400);
  });

  it("Idempotency-Key replays batch-create without duplicating", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = workflowResource(app, { idempotency: { enabled: true } });
    const init = {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": "batch-1" },
      body: JSON.stringify({ items: [{ title: "A" }, { title: "B" }] }),
    };
    const first = await resource.request("/batch-create", init);
    expect(first.status).toBe(201);
    const second = await resource.request("/batch-create", init);
    expect(second.status).toBe(201);
    expect(second.headers.get("Idempotent-Replayed")).toBe("true");
    const list = await (await resource.request("/?limit=100")).json();
    expect(list.data).toHaveLength(2);
  });
});
