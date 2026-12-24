import { describe, it, expect } from "vitest";
import {
  defineCollection,
  canUseMethod,
  hasMethod,
  collectionEndpoint,
  systemFieldsOf,
  writePayload,
  getAvailableTransitions,
  isRecordLocked,
  createRealtimeClient,
} from "../src/index.js";

const docs = defineCollection({
  name: "docs",
  fields: {
    title: { type: "text" },
    status: { type: "select", options: ["draft", "approved"] },
    tenantId: { type: "text" },
    createdAt: { type: "datetime" },
    code: { type: "series", prefix: "DOC-" },
    total: { type: "computed", compute: () => 0 },
    note: { type: "text" },
  },
  methods: ["list", "detail", "create", "update", "delete", "transition", "import"],
  metadata: true,
  tenantField: "tenantId",
  systemFields: ["createdAt"],
  workflow: {
    field: "status",
    initial: "draft",
    editableStates: ["draft"],
    states: { draft: { editable: true }, approved: { editable: false } },
    actions: {
      approve: { from: "draft", to: "approved", roles: ["admin"], requireReason: true },
      archive: { from: "approved", to: "archived" },
    },
  },
});

describe("frontend/backend contract", () => {
  it("opt-in methods are not assumed; declared methods are known", () => {
    const plain = defineCollection({ name: "plain", fields: { title: { type: "text" } } });
    expect(hasMethod(plain, "list")).toBe(true);
    expect(hasMethod(plain, "transition")).toBe(false);
    expect(hasMethod(plain, "batch-update")).toBe(false);
    expect(hasMethod(docs, "transition")).toBe(true);
    expect(hasMethod(docs, "batch-update")).toBe(false);
  });

  it("permissions config default-hides ungranted methods", () => {
    const gated = defineCollection({
      name: "gated",
      fields: { title: { type: "text" } },
      methods: ["list", "detail", "create", "update", "delete", "import"],
      permissions: { list: true, detail: true },
    });
    expect(canUseMethod(gated, "list")).toBe(true);
    expect(canUseMethod(gated, "create")).toBe(false);
    expect(canUseMethod(gated, "import")).toBe(false);
    // No permissions config: mounted methods are offered, server authorizes.
    expect(canUseMethod(docs, "import")).toBe(true);
  });

  it("one endpoint rule: explicit wins, else /api/<name>", () => {
    expect(collectionEndpoint(docs)).toBe("/api/docs");
    expect(collectionEndpoint({ name: "docs", endpoint: "/v1/records/" })).toBe("/v1/records");
  });

  it("kernel fields are stripped from write payloads; metadata nests", () => {
    expect([...systemFieldsOf(docs)].sort()).toEqual(
      ["code", "createdAt", "status", "tenantId", "total"].sort()
    );
    const payload = writePayload(
      docs,
      {
        id: 7,
        title: "A",
        status: "approved",
        tenantId: "other",
        createdAt: "2020-01-01",
        code: "DOC-9",
        total: 5,
        allowedActions: ["approve"],
        metadata: { priority: "high" },
      },
      { mode: "update" }
    );
    expect(payload).toEqual({ title: "A", metadata: { priority: "high" } });
  });

  it("metadata object is dropped when the collection does not mirror metadata:true", () => {
    const plain = defineCollection({ name: "plain", fields: { title: { type: "text" } } });
    expect(writePayload(plain, { title: "A", metadata: { x: 1 } }, { mode: "create" })).toEqual({
      title: "A",
    });
  });

  it("backend workflow shape: actions, editableStates, roles, requireReason", () => {
    expect(isRecordLocked(docs.workflow, { status: "draft" })).toBe(false);
    expect(isRecordLocked(docs.workflow, { status: "approved" })).toBe(true);
    const asAdmin = getAvailableTransitions(docs.workflow, { status: "draft" }, { roles: ["admin"] });
    expect(asAdmin.map((t) => t.name)).toEqual(["approve"]);
    expect(asAdmin[0].requireReason).toBe(true);
    const asStaff = getAvailableTransitions(docs.workflow, { status: "draft" }, { roles: ["staff"] });
    expect(asStaff).toEqual([]);
  });

  it("server allowedActions is authoritative over local role guesses", () => {
    // Detail response says approve is allowed even though local user
    // roles would hide it; archive is not offered from draft.
    const transitions = getAvailableTransitions(
      docs.workflow,
      { status: "draft", allowedActions: ["approve"] },
      { roles: ["staff"] }
    );
    expect(transitions.map((t) => t.name)).toEqual(["approve"]);
    const none = getAvailableTransitions(
      docs.workflow,
      { status: "draft", allowedActions: [] },
      { roles: ["admin"] }
    );
    expect(none).toEqual([]);
  });

  it("realtime client has no tenant option and SSR is not fake-connected", () => {
    const client = createRealtimeClient({ url: "/api/events", autoConnect: false });
    expect(client.status).toBe("disconnected");
    const ssr = createRealtimeClient({ url: "/api/events" });
    expect(ssr.status).toBe("disconnected");
  });

  it("derives contract facts from an imported backend resource, frontend config wins", () => {
    const resource = {
      name: "orders",
      table: { id: { dataType: "number", primary: true }, title: { dataType: "string" }, status: { dataType: "string" }, tenantId: { dataType: "string" }, deletedAt: { dataType: "date" } },
      methods: ["list", "detail", "create", "update", "delete", "transition"],
      metadata: true,
      softDelete: "deletedAt",
      timestamps: true,
      tenancy: { field: "tenantId" },
      hidden: ["secret"],
      workflow: { field: "status", actions: { approve: { from: "draft", to: "approved" } } },
    };
    const derived = defineCollection({ resource } as any);
    expect(derived.methods).toContain("transition");
    expect(derived.metadata).toBe(true);
    expect(derived.tenantField).toBe("tenantId");
    expect(derived.systemFields).toEqual(
      expect.arrayContaining(["secret", "deletedAt", "createdAt", "updatedAt", "tenantId", "status"])
    );
    expect(derived.workflow?.actions?.approve.to).toBe("approved");

    const overridden = defineCollection({
      resource,
      methods: ["list", "detail"],
      metadata: false,
    } as any);
    expect(overridden.methods).toEqual(["list", "detail"]);
    expect(overridden.metadata).toBe(false);
  });
});

describe("permissions data layer: grants derivation + presentation", () => {
  const resource = {
    name: "orders",
    table: {
      id: { dataType: "number", primary: true },
      title: { dataType: "string" },
      secret: { dataType: "string" },
      cost: { dataType: "number" },
      deletedAt: { dataType: "date" },
    },
    methods: ["list", "detail", "create", "update", "delete", "restore", "aggregate"],
    softDelete: "deletedAt",
    search: { fields: ["title"] },
    filter: { allow: ["title"] },
    aggregate: { defaultMetrics: ["count", "sum:cost"] },
    defaultSort: { field: "title", direction: "asc" },
    pagination: { defaultLimit: 50, maxLimit: 200 },
    hidden: ["secret"],
    fields: {
      cost: { read: ["admin"], write: false },
    },
    roles: { list: ["staff", "admin"], detail: ["staff", "admin"], create: ["admin"] },
    permissions: { update: "orders:update", delete: "orders:delete" },
    // restore/aggregate have no covering policy: fail-closed server-side.
  };

  it("derives grants mirroring server gates; uncovered methods denied", async () => {
    const { derivePermissionsFromResource } = await import("../src/index.js");
    const staff = derivePermissionsFromResource(resource, {
      roles: ["staff"],
      permissions: ["orders:update"],
    });
    expect(staff).toEqual({
      list: true, detail: true, create: false, update: true,
      delete: false, restore: false, aggregate: false,
    });
    const admin = derivePermissionsFromResource(resource, {
      roles: ["admin"],
      permissions: { "orders:update": true, "orders:delete": true },
    });
    expect(admin.create).toBe(true);
    expect(admin.delete).toBe(true);
    expect(admin.restore).toBe(false);
  });

  it("public resource grants; authorize unknown derives denied", async () => {
    const { derivePermissionsFromResource } = await import("../src/index.js");
    expect(
      derivePermissionsFromResource({ name: "x", public: true }, {})
    ).toEqual({ list: true, detail: true, create: true, update: true, delete: true });
    const gated = { name: "x", authorize: () => true };
    expect(derivePermissionsFromResource(gated, { roles: ["admin"] }).list).toBe(false);
    expect(
      derivePermissionsFromResource(gated, { authorize: (m) => m === "list" }).list
    ).toBe(true);
  });

  it("defineCollection({resource, actor}) derives permissions/search/filter/softDelete; explicit wins", async () => {
    const { methodPresentation, recordIsTrashed, searchEnabled } = await import("../src/index.js");
    const col = defineCollection({
      resource,
      actor: { roles: ["staff"], permissions: ["orders:update"] },
    } as any);
    expect(canUseMethod(col, "list")).toBe(true);
    expect(canUseMethod(col, "create")).toBe(false);
    expect(methodPresentation(col, "create")).toBe("hide");
    expect(methodPresentation(col, "create", "disable")).toBe("disable");
    expect(methodPresentation(col, "batch-delete", "show")).toBe("hide");
    expect(col.search).toEqual({ fields: ["title"] });
    expect(searchEnabled(col)).toBe(true);
    expect(col.filter).toEqual({ allow: ["title"] });
    expect(col.softDelete).toBe("deletedAt");
    expect(col.aggregate).toEqual({ metrics: ["count", "sum:cost"] });
    expect(col.pagination).toEqual({ type: undefined, defaultLimit: 50, maxLimit: 200 });
    expect(col.table?.sort).toBe("title");
    expect(recordIsTrashed(col, { deletedAt: "2026-01-01" })).toBe(true);
    expect(recordIsTrashed(col, { deletedAt: null })).toBe(false);
    // Field rules: hidden + FLAC-denied fields do not render for staff.
    expect(col.getField("secret")?.visible).toBe(false);
    expect(col.getField("cost")?.visible).toBe(false);
    const asAdmin = defineCollection({
      resource,
      actor: { roles: ["admin"] },
    } as any);
    expect(asAdmin.getField("cost")?.visible).not.toBe(false);
    expect(asAdmin.getField("cost")?.readOnly).toBe(true);

    const overridden = defineCollection({
      resource,
      actor: { roles: ["staff"] },
      permissions: { list: true, create: true },
      permissionPresentation: { delete: "disable" },
      search: false,
    } as any);
    expect(canUseMethod(overridden, "create")).toBe(true);
    expect(methodPresentation(overridden, "delete")).toBe("disable");
    expect(methodPresentation(overridden, "update")).toBe("hide");
    expect(searchEnabled(overridden)).toBe(false);
  });

  it("no search config on the resource derives search:false", () => {
    const col = defineCollection({
      resource: { name: "plain", table: { id: { dataType: "number" } }, public: true },
    } as any);
    expect(col.search).toBe(false);
  });
});
