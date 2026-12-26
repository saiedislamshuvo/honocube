import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";

function workflowResource(app: any) {
  return app.defineResource({ public: true, name: "posts",
    methods: ["list", "detail", "create", "update", "delete", "transition", "batch-transition", "batch-update", "batch-delete"],
    table: posts,
    validator: z.object({
      title: z.string().optional(),
      status: z.string().optional(),
    }),
    workflow: {
      field: "status",
      initial: "draft",
      editableStates: ["draft", "approved"],
      transitions: [
        { from: "draft", to: "approved", permission: "docs.approve" },
      ],
    },
  });
}

async function createPost(resource: any, body: Record<string, unknown>) {
  const response = await resource.request("/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(201);
  return response.json();
}

describe("Unified auth permission port (issue #334)", () => {
  it("checks a workflow transition through the normalized permission boundary", async () => {
    const { adapter } = await createTestDb();
    const can = vi.fn(async (appContext: any, permission: string, record?: any) => {
      return appContext.role === "admin" && permission === "docs.approve";
    });
    const app = createApp<{ Bindings: Record<string, unknown> }, { role: string }>({
      adapter,
      getContext: () => ({ role: "admin" }),
      auth: { can },
    });
    const resource = workflowResource(app);
    const created: any = await createPost(resource, { title: "Approval Request" });

    const approved = await resource.request(`/${created.data.id}/transition`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "approved" }),
    });
    expect(approved.status).toBe(200);
    const createdBody: any = created;
    const createdRow = createdBody.data;
    expect(createdRow.id).toBeDefined();
    const approvedBody: any = await approved.json();
    expect(approvedBody.data.status).toBe("approved");
  });

  it("fails closed on workflow transition permission when auth.can is absent", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = workflowResource(app);
    const created: any = await createPost(resource, { title: "Must not silently approve" });
    expect(created.success).toBe(true);

    const response = await resource.request(`/${created.data.id}/transition`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "approved" }),
    });
    expect(response.status).toBe(500);
    const body: any = await response.json();
    expect(body.error.code).toBe("INTERNAL_ERROR");
    const row: any = await adapter.findFirst(posts, { where: (cols: any, { eq }: any) => eq(cols.id, created.data.id) });
    expect(row.status).toBe("draft");
    expect(row.status).not.toBe("approved");
  });

  it("normalizes third-party actor permission arguments to the runtime app context", async () => {
    const { authorizePermission, toContractsPermissionInput } = await import("../../src/policy/auth-permission.js");
    let called: any[] = [];
    const auth = {
      can: (context: any, action: string, resource: any) => {
        called = [context, action, resource];
        return action === "docs.approve";
      },
    };
    const input = toContractsPermissionInput({
      actor: { id: "user-1", roles: ["editor"] },
      action: "docs.approve",
      resource: { id: 7 },
      appContext: { id: "user-1", role: "editor" },
    });
    expect(input.actor).toEqual({ id: "user-1", roles: ["editor"] });
    expect(input.action).toBe("docs.approve");
    expect(input.resource).toEqual({ id: 7 });

    const actualResult = await authorizePermission(auth, input);
    expect(actualResult).toBe(true);
    expect(called).toEqual([
      { id: "user-1", roles: ["editor"] },
      "docs.approve",
      { id: 7 },
    ]);
  });
});
