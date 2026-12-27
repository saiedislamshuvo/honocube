import { describe, it, expect } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";
import { createMetadataPlugin } from "../../../metadata/src/index.js";
import {
  createMemoryMetadataDefinitionStore,
  createMemoryMetadataValueStore,
} from "../../../metadata/src/store.js";
import { createAuditPlugin, createMemoryAuditLogStore } from "../../../audit/src/index.js";
import { createImportPlugin, defineImport } from "../../../import/src/index.js";
// Phase 4 binding layer driven against a real in-memory backend:
// list/form/detail, permissions, metadata, audit, restore, search,
// workflow allowedActions, aggregate/batch/import opt-ins.
import {
  defineCollection,
  createApiClient,
  createResourceBinding,
  methodPresentation,
  paginationMetaOf,
  derivePermissionsFromResource,
  injectMetadataIntoCollection,
} from "../../../core/src/index.js";

const ALL_METHODS = [
  "list", "detail", "create", "update", "delete",
  "transition", "restore", "aggregate",
  "batch-create", "batch-update", "batch-delete", "batch-transition",
  "import",
];

async function boot(extra: Record<string, unknown> = {}, appExtra: Record<string, unknown> = {}) {
  const { adapter } = await createTestDb();
  const app = createApp({
    adapter,
    audit: { mode: "sync" },
    plugins: [
      createImportPlugin({ imports: [defineImport({ name: "posts-import", sheets: [{ resource: "posts", lookupBy: "slug" }] })] }),
      createMetadataPlugin({
        public: true,
        tenancy: { mode: "single" },
        definitions: createMemoryMetadataDefinitionStore(),
        values: { posts: createMemoryMetadataValueStore("posts") },
        seed: [
          {
            id: "md-priority",
            resource: "posts",
            name: "priority",
            label: "Priority",
            type: "number",
            defaultValue: 1,
          },
        ],
      } as any),
      createAuditPlugin({
        public: true,
        store: createMemoryAuditLogStore(),
        tenancy: { mode: "single" },
      } as any),
    ],
    ...appExtra,
  } as any);
  const resourceConfig: any = {
    public: true,
    name: "posts",
    methods: ALL_METHODS,
    table: posts,
    validator: z.object({
      title: z.string(),
      slug: z.string().optional(),
      status: z.string().optional(),
      price: z.number().optional(),
    }),
    softDelete: "deletedAt",
    timestamps: true,
    tenancy: false,
    metadata: true,
    audit: true,
    search: { fields: ["title"] },
    filter: { allow: ["status", "price"] },
    aggregate: { defaultMetrics: ["count", "sum:price"] },
    workflow: {
      field: "status",
      initial: "draft",
      editableStates: ["draft"],
      states: { draft: { editable: true }, approved: { editable: false } },
      actions: { approve: { from: "draft", to: "approved" } },
    },
    ...extra,
  };
  const resource = app.defineResource(resourceConfig);
  const api = app.defineApi({ posts: resource });
  const client = createApiClient({
    apiBaseUrl: "http://contract.test",
    fetch: (async (url: string, init?: any) => {
      const parsed = new URL(url);
      return api.request(`${parsed.pathname}${parsed.search}`, init);
    }) as any,
  });
  const collection = defineCollection({
    resource: resourceConfig,
    endpoint: "/posts",
    actor: { roles: ["staff"] },
  } as any);
  const binding = createResourceBinding(collection, client);
  return { api, client, collection, binding, resourceConfig };
}

describe("FE/BE binding layer (phase 4)", () => {
  it("list: sort/search/filter wire contract, flat pagination meta, row allowedActions", async () => {
    const { binding } = await boot();
    await binding.create({ title: "Alpha report", price: 10 } as any);
    await binding.create({ title: "Beta report", price: 30 } as any);
    await binding.create({ title: "Gamma note", price: 20 } as any);

    const sorted: any = await binding.list({ sort: "price", order: "desc", limit: 2, page: 1 });
    expect(sorted.data.map((r: any) => r.title)).toEqual(["Beta report", "Gamma note"]);
    expect(paginationMetaOf(sorted)).toMatchObject({ total: 3, page: 1, totalPages: 2, hasNext: true });
    expect(sorted.data[0].allowedActions).toEqual(["approve"]);

    const searched: any = await binding.list({ q: "report" });
    expect(searched.data.map((r: any) => r.title).sort()).toEqual(["Alpha report", "Beta report"]);

    const filtered: any = await binding.list({ filters: { price: 20 } });
    expect(filtered.data.map((r: any) => r.title)).toEqual(["Gamma note"]);
  });

  it("metadata: definitions, nested write persists, values single+bulk, merged return", async () => {
    const { binding, collection, client } = await boot();
    expect(collection.metadata).toBe(true);
    const definitions = await binding.metadataDefinitions();
    expect(definitions.map((d: any) => d.name)).toContain("priority");

    // The form/list engines bind definitions into the collection
    // first; flat runtime values then nest into the write payload.
    const bound = createResourceBinding(
      injectMetadataIntoCollection(collection, definitions),
      client
    );
    const created: any = await bound.create({ title: "Meta", priority: 5 } as any);
    expect(created.data.priority).toBe(5);
    expect(created.data.metadata).toEqual({ priority: 5 });

    const values = await binding.metadataValues(created.data.id);
    expect(values).toEqual({ priority: 5 });

    const other: any = await binding.create({ title: "Plain" } as any);
    const many = await binding.metadataValuesMany([created.data.id, other.data.id]);
    expect(many[String(created.data.id)]).toEqual({ priority: 5 });
    // Definition default applies where no value was stored.
    expect(many[String(other.data.id)]).toEqual({ priority: 1 });

    const updated: any = await bound.update(created.data.id, { priority: 9 } as any);
    expect(updated.data.priority).toBe(9);
    expect(await binding.metadataValues(created.data.id)).toEqual({ priority: 9 });
  });

  it("workflow transition, batch operations, aggregate and import through the binding", async () => {
    const { binding } = await boot();
    const batch: any = await binding.batchCreate([
      { title: "One", price: 5 },
      { title: "Two", price: 15 },
    ] as any);
    const ids = (batch.data ?? batch.results ?? []).map((r: any) => r.id);
    expect(ids).toHaveLength(2);

    await binding.batchUpdate(ids, { price: 100 } as any);

    const transitioned: any = await binding.transition(ids[0], "approve");
    expect(transitioned.data.status).toBe("approved");
    expect(transitioned.data.allowedActions).toEqual([]);

    const batchTransition: any = await binding.batchTransition([ids[1]], "approve");
    expect(batchTransition).toBeTruthy();
    const detail: any = await binding.detail(ids[1]);
    expect(detail.data.status).toBe("approved");

    const aggregate: any = await binding.aggregate({ metrics: ["count", "sum:price"] });
    const rows = aggregate.data ?? aggregate;
    expect(rows[0].count).toBe(2);
    expect(Number(rows[0].sum_price ?? rows[0]["sum:price"])).toBe(200);

    const preview: any = await binding.importRows([{ title: "Imported", slug: "imported-1", price: 1 }], { dryRun: true });
    expect(preview.results ?? preview).toBeTruthy();
    await binding.importRows([{ title: "Imported", slug: "imported-1", price: 1 }]);
    const after: any = await binding.list({ q: "Imported" });
    expect(after.data).toHaveLength(1);

    const drafts: any = await binding.batchCreate([
      { title: "Draft A" },
      { title: "Draft B" },
    ] as any);
    const draftIds = (drafts.data ?? drafts.results ?? []).map((r: any) => r.id);
    await binding.batchDelete(draftIds);
    const remaining: any = await binding.list({});
    expect(remaining.data.map((r: any) => r.title).sort()).toEqual([
      "Imported",
      "One",
      "Two",
    ]);
  });

  it("trash: delete hides, trashed list + detail reveal, restore resurrects", async () => {
    const { binding } = await boot();
    const created: any = await binding.create({ title: "Trash me" } as any);
    const id = created.data.id;
    await binding.remove(id);

    const live: any = await binding.list({});
    expect(live.data).toHaveLength(0);

    const trashed: any = await binding.list({ trashed: true });
    expect(trashed.data.map((r: any) => r.id)).toEqual([id]);

    const detail: any = await binding.detail(id, { trashed: true });
    expect(detail.data.deletedAt).toBeTruthy();

    await binding.restore(id);
    const restored: any = await binding.list({});
    expect(restored.data.map((r: any) => r.id)).toEqual([id]);
  });

  it("audit trail returns real entries for the record", async () => {
    const { binding } = await boot();
    const created: any = await binding.create({ title: "Audited" } as any);
    await binding.transition(created.data.id, "approve");
    const entries = await binding.auditTrail(created.data.id);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.map((e: any) => e.action)).toContain("create");
  });

  it("permissions: grants derive from backend roles; presentation hides; server still enforces", async () => {
    let role = "staff";
    const { binding, collection, resourceConfig } = await boot(
      {
        public: false,
        roles: {
          list: ["staff", "admin"],
          detail: ["staff", "admin"],
          create: ["staff", "admin"],
          update: ["staff", "admin"],
          delete: ["admin"],
          transition: ["staff", "admin"],
          restore: ["admin"],
          aggregate: ["admin"],
          "batch-create": ["staff", "admin"],
          "batch-update": ["staff", "admin"],
          "batch-delete": ["admin"],
          "batch-transition": ["staff", "admin"],
          import: ["admin"],
        },
      },
      {
        getContext: () => ({ role }),
        auth: { getRole: (ctx: any) => [ctx.role] },
      }
    );

    const grants = derivePermissionsFromResource(resourceConfig, { roles: ["staff"] });
    expect(grants.create).toBe(true);
    expect(grants.delete).toBe(false);
    expect(collection.permissions?.delete).toBe(false);
    expect(methodPresentation(collection, "delete")).toBe("hide");
    expect(methodPresentation(collection, "create")).toBe("show");

    const created: any = await binding.create({ title: "Guarded" } as any);
    // Denied-but-called: the binding does not grant; the server 403s.
    await expect(binding.remove(created.data.id)).rejects.toThrow();

    role = "admin";
    await binding.remove(created.data.id);
    const trashed: any = await binding.list({ trashed: true });
    expect(trashed.data.map((r: any) => r.id)).toEqual([created.data.id]);
  });

  it("unmounted opt-in throws in the binding before any request; route is 404", async () => {
    const { api, client } = await boot({ methods: ["list", "detail", "create", "update", "delete"] });
    const plain = defineCollection({
      name: "posts",
      endpoint: "/posts",
      fields: { title: { type: "text" } },
    } as any);
    const plainBinding = createResourceBinding(plain, client);
    await expect(plainBinding.restore(1)).rejects.toThrow(/restore/);
    await expect(plainBinding.aggregate()).rejects.toThrow(/aggregate/);
    const res = await api.request("/posts/1/restore", { method: "POST" });
    expect(res.status).toBe(404);
  });
});
