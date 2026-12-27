import { describe, it, expect } from "vitest";
import { SYSTEM_TENANT_SCOPE, tenantScope } from "@honocube/contracts";
import { createApp } from "@honocube/api";
import { createMetadataPlugin } from "../src/plugin.js";
import {
  createCustomObjectService,
  CustomObjectInUseError,
  CustomObjectNotFoundError,
} from "../src/custom-objects.js";
import {
  createMemoryCustomObjectStore,
  createMemoryCustomRecordStore,
  createMemoryMetadataDefinitionStore,
  createMemoryMetadataValueStore,
  CustomObjectDuplicateError,
} from "../src/store.js";

/**
 * Dynamic custom objects: separate service, same plugin, explicit
 * opt-in stores. Single mode objects are just objects (no scope, no
 * tenant); multi mode shared + own overlay with the PR399 auth split
 * (operator shared, tenant own, default deny), records always the
 * writing tenant's own, object delete blocked while records exist.
 */
const projects = {
  id: "co1",
  name: "projects",
  label: "Project",
  pluralLabel: "Projects",
  fields: [
    { id: "f1", name: "title", label: "Title", type: "text" as const, required: true },
    { id: "f2", name: "budget", label: "Budget", type: "number" as const },
    {
      id: "f3",
      name: "status",
      label: "Status",
      type: "select" as const,
      options: ["open", "done"],
      defaultValue: "open",
    },
  ],
};

function memoryService(extra: Record<string, unknown> = {}) {
  return createCustomObjectService({
    objects: createMemoryCustomObjectStore(),
    records: createMemoryCustomRecordStore(),
    ...extra,
  } as any);
}

describe("createCustomObjectService — single mode (no tenant concepts)", () => {
  it("stores are explicit: missing stores fail at construction", () => {
    expect(() => createCustomObjectService({} as any)).toThrow(
      /objects store is required/
    );
    expect(() =>
      createCustomObjectService({
        objects: createMemoryCustomObjectStore(),
      } as any)
    ).toThrow(/records store is required/);
  });

  it("object + record CRUD, validation, defaults, query, delete blocked", async () => {
    const service = memoryService({ tenancy: { mode: "single" } });
    const created = await service.createObject(projects);
    expect(created.tenantId).toBeUndefined();
    expect((await service.listObjects()).map((o) => o.name)).toEqual(["projects"]);
    expect((await service.getObject("projects"))?.label).toBe("Project");
    await expect(service.createObject({ ...projects, id: "co2" })).rejects.toThrow(
      CustomObjectDuplicateError
    );
    // tenantId in single mode is rejected loudly, never stripped.
    await expect(
      service.createObject({ ...projects, id: "co3", name: "tasks", tenantId: "t1" })
    ).rejects.toThrow(/single mode/);

    const alpha = await service.createRecord("projects", {
      title: "Alpha",
      budget: 100,
    });
    expect(alpha.values.status).toBe("open"); // default applied on read
    const beta = await service.createRecord("projects", {
      title: "Beta",
      budget: 300,
      status: "done",
    });
    await expect(service.createRecord("projects", { budget: 1 })).rejects.toThrow(
      /Title is required/
    );
    await expect(
      service.createRecord("projects", { title: "X", typo: 1 })
    ).rejects.toThrow(/Unknown/);
    await expect(service.createRecord("nope", { title: "X" })).rejects.toThrow(
      CustomObjectNotFoundError
    );

    const page = await service.listRecords("projects", {
      filter: { status: "open" },
      sort: "budget",
      order: "desc",
    });
    expect(page.total).toBe(1);
    expect(page.data[0]!.id).toBe(alpha.id);
    expect((await service.listRecords("projects", { search: "bet" })).total).toBe(1);
    await expect(
      service.listRecords("projects", { filter: { nope: 1 } })
    ).rejects.toThrow(/Cannot filter/);

    const patched = await service.patchRecord("projects", alpha.id, {
      budget: 150,
    });
    expect(patched?.values).toMatchObject({ title: "Alpha", budget: 150 });
    const replaced = await service.replaceRecord("projects", beta.id, {
      title: "Beta v2",
    });
    expect(replaced?.values.budget).toBeUndefined();
    expect(await service.getRecord("projects", "missing")).toBeUndefined();

    // Delete blocked while records exist; no cascade.
    await expect(service.deleteObject("projects")).rejects.toThrow(
      CustomObjectInUseError
    );
    expect(await service.deleteRecord("projects", alpha.id)).toBe(true);
    expect(await service.deleteRecord("projects", beta.id)).toBe(true);
    expect(await service.deleteObject("projects")).toBe(true);
    expect(await service.getObject("projects")).toBeUndefined();
  });

  it("fields evolve: added field defaults old records, removed field pruned on patch, name immutable", async () => {
    const service = memoryService({ tenancy: { mode: "single" } });
    await service.createObject(projects);
    const record = await service.createRecord("projects", {
      title: "Alpha",
      budget: 100,
    });
    const evolved = await service.updateObject("projects", {
      fields: [
        ...projects.fields.filter((f) => f.name !== "budget"),
        {
          id: "f4",
          name: "priority",
          label: "Priority",
          type: "select" as const,
          options: ["low", "high"],
          defaultValue: "low",
        },
      ],
    });
    expect(evolved?.fields.map((f) => f.name)).toEqual([
      "title",
      "status",
      "priority",
    ]);
    const read = await service.getRecord("projects", record.id);
    expect(read?.values.priority).toBe("low");
    expect(read?.values.budget).toBeUndefined(); // defined fields only
    const patched = await service.patchRecord("projects", record.id, {
      title: "Alpha 2",
    });
    expect(patched?.values.budget).toBeUndefined();
    await expect(
      service.updateObject("projects", { name: "renamed" })
    ).rejects.toThrow(/immutable/);
  });
});

describe("createCustomObjectService — multi mode (shared + own overlay)", () => {
  it("tenant shadows shared, records isolated, scope-less call throws", async () => {
    const service = memoryService();
    const a = tenantScope("tenant-a");
    const b = tenantScope("tenant-b");
    await service.createObject(SYSTEM_TENANT_SCOPE, projects);
    // Both tenants see the shared object; records are their own.
    const recordA = await service.createRecord(a, "projects", { title: "A's" });
    await service.createRecord(b, "projects", { title: "B's" });
    expect((await service.listRecords(a, "projects")).total).toBe(1);
    expect((await service.listRecords(b, "projects")).data[0]!.values.title).toBe(
      "B's"
    );
    expect(await service.getRecord(b, "projects", recordA.id)).toBeUndefined();
    expect(await service.deleteRecord(b, "projects", recordA.id)).toBe(false);

    // Tenant A shadows the shared object for itself only.
    await service.createObject(a, {
      ...projects,
      id: "co-a",
      label: "Our Projects",
      fields: [
        ...projects.fields,
        { id: "f9", name: "code", label: "Code", type: "text" as const, required: true },
      ],
    });
    expect((await service.getObject(a, "projects"))?.label).toBe("Our Projects");
    expect((await service.getObject(b, "projects"))?.label).toBe("Project");
    // A's writes now validate against A's shape; B's against shared.
    await expect(service.createRecord(a, "projects", { title: "No code" })).rejects.toThrow(
      /Code is required/
    );
    await service.createRecord(b, "projects", { title: "B fine" });
    // Same name, different tenant is fine; same tenant twice is not.
    await service.createObject(b, { ...projects, id: "co-b" });
    await expect(service.createObject(b, { ...projects, id: "co-b2" })).rejects.toThrow(
      CustomObjectDuplicateError
    );
    // A tenant cannot update/delete the shared object (reads absent
    // as a write target); the operator cannot delete it while any
    // tenant's records exist.
    const service2 = memoryService();
    await service2.createObject(SYSTEM_TENANT_SCOPE, projects);
    expect(await service2.updateObject(a, "projects", { label: "Hijack" })).toBeUndefined();
    expect(await service2.deleteObject(a, "projects")).toBe(false);
    await service2.createRecord(a, "projects", { title: "A's" });
    await expect(
      service2.deleteObject(SYSTEM_TENANT_SCOPE, "projects")
    ).rejects.toThrow(CustomObjectInUseError);
    // Scope-less calls in multi mode throw loudly.
    await expect((service as any).listObjects()).rejects.toThrow(/scope is required/);
  });
});

function pluginSetup(extra: Record<string, unknown> = {}) {
  const plugin = createMetadataPlugin({
    authorize: async () => true,
    authorizeDefinitions: async (c: any) => c.req.header("x-operator") === "1",
    definitions: createMemoryMetadataDefinitionStore(),
    values: { purchase_orders: createMemoryMetadataValueStore("purchase_orders") },
    customObjects: {
      objects: createMemoryCustomObjectStore(),
      records: createMemoryCustomRecordStore(),
    },
    ...extra,
  } as any);
  const app = createApp({
    adapter: {} as any,
    getContext: (c: any) => ({ tenantId: c.req.header("x-tenant") || undefined }),
    plugins: [plugin],
  } as any);
  const api = app.defineApi({});
  const as = (tenant?: string, operator = false) => ({
    headers: {
      "content-type": "application/json",
      ...(tenant ? { "x-tenant": tenant } : {}),
      ...(operator ? { "x-operator": "1" } : {}),
    },
  });
  return { api, as };
}

describe("metadata plugin custom-object routes", () => {
  it("opt-in only: without stores /metadata/objects* is 404", async () => {
    const { api, as } = pluginSetup({ customObjects: undefined });
    expect((await api.request("/metadata/objects", as("tenant-a"))).status).toBe(404);
    expect(
      (await api.request("/metadata/objects/projects/records", as("tenant-a"))).status
    ).toBe(404);
  });

  it("auth split: operator shared, tenant own, records tenant-owned, default deny", async () => {
    const { api, as } = pluginSetup();
    // Tenant admin cannot create a shared object; operator can.
    expect(
      (
        await api.request("/metadata/objects?shared=1", {
          method: "POST",
          ...as("tenant-a"),
          body: JSON.stringify(projects),
        })
      ).status
    ).toBe(403);
    const shared = await api.request("/metadata/objects?shared=1", {
      method: "POST",
      ...as(undefined, true),
      body: JSON.stringify(projects),
    });
    expect(shared.status).toBe(201);
    // Tenant creates its own object + records; unresolved tenant 403.
    expect(
      (
        await api.request("/metadata/objects", {
          method: "POST",
          ...as(),
          body: JSON.stringify({ ...projects, id: "co-x", name: "tasks" }),
        })
      ).status
    ).toBe(403);
    const own = await api.request("/metadata/objects", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({ ...projects, id: "co-a", label: "Our Projects" }),
    });
    expect(own.status).toBe(201);
    expect(((await own.json()) as any).data.tenantId).toBe("tenant-a");
    // Effective list: A sees its shadow, B sees shared.
    const listA = (await (await api.request("/metadata/objects", as("tenant-a"))).json()) as any;
    expect(listA.data[0].label).toBe("Our Projects");
    const listB = (await (await api.request("/metadata/objects", as("tenant-b"))).json()) as any;
    expect(listB.data[0].label).toBe("Project");
    // Shared list is operator-only.
    expect(
      (await api.request("/metadata/objects?shared=1", as("tenant-a"))).status
    ).toBe(403);
    expect(
      (await api.request("/metadata/objects?shared=1", as(undefined, true))).status
    ).toBe(200);

    // Records: A writes, B cannot see; operator hook alone (no
    // tenant) cannot read records.
    const record = await api.request("/metadata/objects/projects/records", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({ values: { title: "Alpha", budget: 100 } }),
    });
    expect(record.status).toBe(201);
    const recordId = ((await record.json()) as any).data.id;
    expect(
      (await api.request(`/metadata/objects/projects/records/${recordId}`, as("tenant-b"))).status
    ).toBe(404);
    expect(
      (await api.request("/metadata/objects/projects/records", as(undefined, true))).status
    ).toBe(403);
    const filtered = (await (
      await api.request(
        "/metadata/objects/projects/records?filter.budget=100&search=alp",
        as("tenant-a")
      )
    ).json()) as any;
    expect(filtered.total).toBe(1);
    // Unknown query parameter / filter field fail loud.
    expect(
      (await api.request("/metadata/objects/projects/records?bogus=1", as("tenant-a"))).status
    ).toBe(400);
    expect(
      (await api.request("/metadata/objects/projects/records?filter.nope=1", as("tenant-a"))).status
    ).toBe(400);
    // Validation + unknown object.
    expect(
      (
        await api.request("/metadata/objects/projects/records", {
          method: "POST",
          ...as("tenant-a"),
          body: JSON.stringify({ values: { budget: 1 } }),
        })
      ).status
    ).toBe(422);
    expect(
      (await api.request("/metadata/objects/nope/records", as("tenant-a"))).status
    ).toBe(404);

    // Object delete blocked while records exist (409), then works.
    expect(
      (
        await api.request("/metadata/objects/projects", {
          method: "DELETE",
          ...as("tenant-a"),
        })
      ).status
    ).toBe(409);
    expect(
      (
        await api.request(`/metadata/objects/projects/records/${recordId}`, {
          method: "DELETE",
          ...as("tenant-a"),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await api.request("/metadata/objects/projects", {
          method: "DELETE",
          ...as("tenant-a"),
        })
      ).status
    ).toBe(200);
    // Shared object still there for B; tenant cannot delete it.
    expect(
      (await api.request("/metadata/objects/projects", as("tenant-b"))).status
    ).toBe(200);
    expect(
      (
        await api.request("/metadata/objects/projects", {
          method: "DELETE",
          ...as("tenant-b"),
        })
      ).status
    ).toBe(403);
  });

  it("default deny: no authorize hooks, no access (shared or own)", async () => {
    const { api, as } = pluginSetup({
      authorize: undefined,
      authorizeDefinitions: undefined,
    });
    expect((await api.request("/metadata/objects", as("tenant-a"))).status).toBe(403);
    expect(
      (
        await api.request("/metadata/objects?shared=1", {
          method: "POST",
          ...as(undefined, true),
          body: JSON.stringify(projects),
        })
      ).status
    ).toBe(403);
  });

  it("single mode routes: plain objects, one gate, tenantId rejected", async () => {
    const { api, as } = pluginSetup({
      tenancy: { mode: "single" },
      authorizeDefinitions: undefined,
      authorize: async () => true,
    });
    const created = await api.request("/metadata/objects", {
      method: "POST",
      ...as(),
      body: JSON.stringify(projects),
    });
    expect(created.status).toBe(201);
    expect(((await created.json()) as any).data.tenantId).toBeUndefined();
    expect(
      (
        await api.request("/metadata/objects", {
          method: "POST",
          ...as(),
          body: JSON.stringify({ ...projects, id: "co2", name: "tasks", tenantId: "t1" }),
        })
      ).status
    ).toBe(422);
    const record = await api.request("/metadata/objects/projects/records", {
      method: "POST",
      ...as(),
      body: JSON.stringify({ values: { title: "Alpha" } }),
    });
    expect(record.status).toBe(201);
    const list = (await (
      await api.request("/metadata/objects/projects/records", as())
    ).json()) as any;
    expect(list.total).toBe(1);
    expect(list.data[0].values.status).toBe("open");
  });

  it("seed objects register at boot (shared; single rejects tenant seed)", async () => {
    const { api, as } = pluginSetup({
      customObjects: {
        objects: createMemoryCustomObjectStore(),
        records: createMemoryCustomRecordStore(),
        seed: [projects],
      },
    });
    const list = (await (await api.request("/metadata/objects", as("tenant-a"))).json()) as any;
    expect(list.data.map((o: any) => o.name)).toEqual(["projects"]);
    expect(() =>
      pluginSetup({
        tenancy: { mode: "single" },
        authorizeDefinitions: undefined,
        customObjects: {
          objects: createMemoryCustomObjectStore(),
          records: createMemoryCustomRecordStore(),
          seed: [{ ...projects, tenantId: "tenant-a" }],
        },
      })
    ).toThrow(/single mode/);
  });
});
