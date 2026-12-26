import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";
// Frontend contract surface, driven against a real in-memory backend.
// This is the regression net for the FE/BE drift the frontend audit
// found: workflow PATCH, realtime tenant param, opt-in blindness, and
// kernel fields riding write payloads.
import {
  defineCollection,
  createApiClient,
  createRealtimeClient,
  canUseMethod,
  collectionEndpoint,
  writePayload,
  getAvailableTransitions,
} from "../../../core/src/index.js";

async function boot() {
  const { adapter } = await createTestDb();
  const app = createApp({ adapter });
  const resourceConfig: any = {
    public: true,
    name: "posts",
    methods: ["list", "detail", "create", "update", "delete", "transition"],
    table: posts,
    validator: z.object({
      title: z.string(),
      status: z.string().optional(),
      tenantId: z.string().optional(),
      createdAt: z.string().optional(),
    }),
    softDelete: "deletedAt",
    timestamps: true,
    tenancy: false,
    workflow: {
      field: "status",
      initial: "draft",
      editableStates: ["draft"],
      states: { draft: { editable: true }, approved: { editable: false } },
      actions: {
        approve: { from: "draft", to: "approved", requireReason: true },
      },
    },
  };
  const resource = app.defineResource(resourceConfig);
  // Resources live in routes: the mount key is the path, chosen by the
  // developer — here deliberately not the resource name.
  const api = app.defineApi({ records: resource });
  const client = createApiClient({
    apiBaseUrl: "http://contract.test",
    fetch: (async (url: string, init?: any) => {
      const parsed = new URL(url);
      return api.request(`${parsed.pathname}${parsed.search}`, init);
    }) as any,
  });
  // Frontend config is separate; importing the backend definition is
  // optional and the endpoint is customized to the actual route.
  const collection = defineCollection({
    resource: resourceConfig,
    endpoint: "/records",
  } as any);
  return { api, client, collection };
}

describe("FE/BE contract alignment", () => {
  it("derives methods/workflow/kernel fields from the resource; endpoint is the route", async () => {
    const { collection } = await boot();
    expect(collectionEndpoint(collection)).toBe("/records");
    expect(canUseMethod(collection, "transition")).toBe(true);
    expect(canUseMethod(collection, "batch-update")).toBe(false);
    expect(canUseMethod(collection, "import")).toBe(false);
    expect(collection.systemFields).toEqual(
      expect.arrayContaining(["deletedAt", "createdAt", "updatedAt", "status"])
    );
  });

  it("create strips kernel fields; detail allowedActions drives transitions; POST transition executes", async () => {
    const { client, collection } = await boot();
    const endpoint = collectionEndpoint(collection);

    const created: any = await client.post(
      endpoint,
      writePayload(
        collection,
        {
          title: "Hello",
          status: "approved",
          tenantId: "forged",
          createdAt: "2000-01-01",
          deletedAt: "2000-01-01",
        },
        { mode: "create" }
      )
    );
    expect(created.data.status).toBe("draft");
    expect(created.data.deletedAt ?? null).toBeNull();
    const id = created.data.id;

    const detail: any = await client.get(`${endpoint}/${id}`);
    expect(detail.data.allowedActions).toContain("approve");
    const available = getAvailableTransitions(collection.workflow, detail.data, {});
    expect(available.map((t: any) => t.name)).toEqual(["approve"]);
    expect(available[0].requireReason).toBe(true);

    const transitioned: any = await client.post(`${endpoint}/${id}/transition`, {
      action: "approve",
      reason: "looks good",
      expectedState: "draft",
    });
    expect(transitioned.data.status).toBe("approved");
    expect(transitioned.data.allowedActions).toEqual([]);
  });

  it("PATCH of the workflow status field is rejected by the backend", async () => {
    const { api, client, collection } = await boot();
    const endpoint = collectionEndpoint(collection);
    const created: any = await client.post(endpoint, { title: "Nope" });
    const res = await api.request(`${endpoint}/${created.data.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "approved" }),
    });
    expect(res.status).toBe(403);
    const body: any = await res.json();
    expect(JSON.stringify(body)).toContain("WORKFLOW_STATUS_FORBIDDEN");
  });

  it("opt-in methods the frontend hides are really not mounted", async () => {
    const { api, collection } = await boot();
    expect(canUseMethod(collection, "batch-update")).toBe(false);
    const res = await api.request("/records/batch-update", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [1], data: { title: "x" } }),
    });
    expect(res.status).toBe(404);
  });

  it("realtime client never puts a tenant in the events URL", () => {
    const urls: string[] = [];
    class FakeEventSource {
      onopen: any;
      onmessage: any;
      onerror: any;
      constructor(url: string) {
        urls.push(url);
      }
      close() {}
    }
    const g = globalThis as any;
    const prevWindow = g.window;
    const prevEventSource = g.EventSource;
    g.window = {};
    g.EventSource = FakeEventSource;
    try {
      const client = createRealtimeClient({
        url: "/api/events",
        resources: ["posts"],
        types: ["create"],
        // @ts-expect-error tenantId is not a realtime option anymore
        tenantId: "tenant-A",
      });
      client.disconnect();
    } finally {
      g.window = prevWindow;
      g.EventSource = prevEventSource;
    }
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("resources=posts");
    expect(urls[0]).not.toContain("tenantId");
  });
});
