import { describe, it, expect } from "vitest";
import {
  SYSTEM_TENANT_SCOPE,
  tenantScope,
  validateMetadataDefinition,
  validateMetadataValues,
  MetadataValidationError,
} from "@honocube/contracts";
import { createMetadataService, MetadataNotEnabledError } from "../src/service.js";
import {
  createMemoryMetadataDefinitionStore,
  createMemoryMetadataValueStore,
} from "../src/store.js";

const scopeA = tenantScope("tenant-a");
const scopeB = tenantScope("tenant-b");

function setup() {
  return createMetadataService({
    definitions: createMemoryMetadataDefinitionStore(),
    values: { purchase_orders: createMemoryMetadataValueStore("purchase_orders") },
  });
}

const warranty = {
  id: "md1",
  resource: "purchase_orders",
  name: "warrantyMonths",
  label: "Warranty Months",
  type: "number" as const,
  required: true,
};
const grade = {
  id: "md2",
  resource: "purchase_orders",
  name: "grade",
  label: "Grade",
  type: "select" as const,
  options: ["a", "b"],
  defaultValue: "a",
};

describe("metadata definition validation", () => {
  it("rejects bad names, unknown types, select without options, bad defaults", () => {
    expect(validateMetadataDefinition(warranty).valid).toBe(true);
    expect(validateMetadataDefinition({ ...warranty, name: "9bad-name" }).errors.name).toBeTruthy();
    expect(validateMetadataDefinition({ ...warranty, type: "json" as any }).errors.type).toBeTruthy();
    expect(validateMetadataDefinition({ ...grade, options: [] }).errors.options).toBeTruthy();
    expect(validateMetadataDefinition({ ...grade, options: ["a", "a"] }).errors.options).toBeTruthy();
    expect(validateMetadataDefinition({ ...warranty, options: ["x"] }).errors.options).toBeTruthy();
    expect(validateMetadataDefinition({ ...grade, defaultValue: "z" }).errors.defaultValue).toBeTruthy();
    expect(validateMetadataDefinition({ ...warranty, label: "" }).errors.label).toBeTruthy();
    expect(validateMetadataDefinition({ ...warranty, resource: "" }).errors.resource).toBeTruthy();
  });
});

describe("metadata value validation", () => {
  const defs = [warranty, grade];
  it("required, type, options, unknown keys", () => {
    expect(validateMetadataValues(defs, {}).errors.warrantyMonths).toMatch(/required/);
    expect(validateMetadataValues(defs, { warrantyMonths: "abc" }).valid).toBe(false);
    expect(validateMetadataValues(defs, { warrantyMonths: 12, grade: "z" }).errors.grade).toMatch(/one of/);
    expect(validateMetadataValues(defs, { warrantyMonths: 12, typo: 1 }).errors.typo).toMatch(/Unknown/);
    expect(validateMetadataValues(defs, { warrantyMonths: 12 }).valid).toBe(true);
    // partial skips required
    expect(validateMetadataValues(defs, {}, { partial: true }).valid).toBe(true);
  });
  it("boolean/date/text shapes", () => {
    const d = [
      { id: "1", resource: "r", name: "flag", label: "Flag", type: "boolean" as const },
      { id: "2", resource: "r", name: "when", label: "When", type: "date" as const },
      { id: "3", resource: "r", name: "note", label: "Note", type: "text" as const },
    ];
    expect(validateMetadataValues(d, { flag: "yes" }).valid).toBe(false);
    expect(validateMetadataValues(d, { flag: true, when: "2026-01-01", note: "x" }).valid).toBe(true);
    expect(validateMetadataValues(d, { when: "not-a-date" }).valid).toBe(false);
    expect(validateMetadataValues(d, { note: 42 }).valid).toBe(false);
  });
});

describe("createMetadataService", () => {
  it("explicit stores required; mismatched value store fails loud", () => {
    expect(() => createMetadataService({} as any)).toThrow(/definitions store is required/);
    expect(() =>
      createMetadataService({ definitions: createMemoryMetadataDefinitionStore() } as any)
    ).toThrow(/values is required/);
    expect(() =>
      createMetadataService({
        definitions: createMemoryMetadataDefinitionStore(),
        values: { orders: createMemoryMetadataValueStore("purchase_orders") },
      })
    ).toThrow(/bound to resource/);
  });

  it("define/list/get/set/patch/delete values with defaults and validation", async () => {
    const svc = setup();
    await svc.defineField(SYSTEM_TENANT_SCOPE, warranty);
    await svc.defineField(SYSTEM_TENANT_SCOPE, grade);
    expect(await svc.listDefinitions(SYSTEM_TENANT_SCOPE, "purchase_orders")).toHaveLength(2);

    // Required enforced on set; typed error carries field errors.
    await expect(svc.setValues(scopeA, "purchase_orders", 42, {})).rejects.toThrow(
      MetadataValidationError
    );
    const record = await svc.setValues(scopeA, "purchase_orders", 42, { warrantyMonths: 24 });
    expect(record.recordId).toBe("42");
    // Effective values fill the grade default.
    const got = await svc.getValues(scopeA, "purchase_orders", 42);
    expect(got.values).toEqual({ warrantyMonths: 24, grade: "a" });
    // B cannot read A's values (fail closed; B's effective
    // definitions still supply defaults, but no stored values leak).
    expect((await svc.getValues(scopeB, "purchase_orders", 42)).values).toEqual({
      grade: "a",
    });
    expect((await svc.getValues(scopeB, "purchase_orders", 42)).record).toBeUndefined();

    const patched = await svc.patchValues(scopeA, "purchase_orders", 42, { grade: "b" });
    expect(patched.values).toEqual({ warrantyMonths: 24, grade: "b" });
    // null removes a key; removing a required field then fails validation.
    await expect(
      svc.patchValues(scopeA, "purchase_orders", 42, { warrantyMonths: null })
    ).rejects.toThrow(MetadataValidationError);
    await svc.patchValues(scopeA, "purchase_orders", 42, { grade: null });
    expect((await svc.getValues(scopeA, "purchase_orders", 42)).values.grade).toBe("a");

    expect(await svc.deleteValues(scopeA, "purchase_orders", 42)).toBe(true);
    expect((await svc.getValues(scopeA, "purchase_orders", 42)).record).toBeUndefined();
  });

  it("resource without a value store is not enabled (loud, typed)", async () => {
    const svc = setup();
    expect(svc.isEnabled("purchase_orders")).toBe(true);
    expect(svc.isEnabled("invoices")).toBe(false);
    await expect(
      svc.defineField(SYSTEM_TENANT_SCOPE, { ...warranty, id: "x", resource: "invoices" })
    ).rejects.toThrow(MetadataNotEnabledError);
    await expect(svc.setValues(scopeA, "invoices", 1, {})).rejects.toThrow(
      /metadata: true/
    );
    await expect(svc.getValues(scopeA, "invoices", 1)).rejects.toThrow(
      MetadataNotEnabledError
    );
  });

  it("invalid definition rejected before storage; duplicate rejected", async () => {
    const svc = setup();
    await expect(
      svc.defineField(SYSTEM_TENANT_SCOPE, { ...warranty, name: "bad name" })
    ).rejects.toThrow(MetadataValidationError);
    await svc.defineField(SYSTEM_TENANT_SCOPE, warranty);
    // Same owner, same (resource, name), different id: duplicate.
    await expect(
      svc.defineField(SYSTEM_TENANT_SCOPE, { ...warranty, id: "md-other" })
    ).rejects.toThrow(/already exists/);
    expect(
      await svc.listDefinitions(SYSTEM_TENANT_SCOPE, "purchase_orders")
    ).toHaveLength(1);
  });
});

describe("tenant-scoped definitions (shared + own overlay)", () => {
  it("tenant shadows shared label/type/options; shared applies where no shadow", async () => {
    const svc = setup();
    await svc.defineField(SYSTEM_TENANT_SCOPE, warranty);
    await svc.defineField(SYSTEM_TENANT_SCOPE, grade);
    // Tenant A shadows warrantyMonths as optional text and adds its
    // own field; tenant B keeps the shared shape.
    await svc.defineField(scopeA, {
      id: "md-a-warranty",
      resource: "purchase_orders",
      name: "warrantyMonths",
      label: "Warranty (A)",
      type: "text",
    });
    await svc.defineField(scopeA, {
      id: "md-a-region",
      resource: "purchase_orders",
      name: "region",
      label: "Region",
      type: "select",
      options: ["north", "south"],
    });

    const effectiveA = await svc.listDefinitions(scopeA, "purchase_orders");
    expect(effectiveA.map((d) => d.name).sort()).toEqual([
      "grade",
      "region",
      "warrantyMonths",
    ]);
    const shadowed = effectiveA.find((d) => d.name === "warrantyMonths")!;
    expect(shadowed.label).toBe("Warranty (A)");
    expect(shadowed.type).toBe("text");
    expect(shadowed.tenantId).toBe("tenant-a");
    // Shared grade still applies to A; B sees only the shared set.
    expect(effectiveA.find((d) => d.name === "grade")?.tenantId).toBeUndefined();
    const effectiveB = await svc.listDefinitions(scopeB, "purchase_orders");
    expect(effectiveB.map((d) => d.name).sort()).toEqual([
      "grade",
      "warrantyMonths",
    ]);
    expect(
      effectiveB.find((d) => d.name === "warrantyMonths")?.type
    ).toBe("number");
    // Operator list is the shared set only.
    expect(
      (await svc.listDefinitions(SYSTEM_TENANT_SCOPE, "purchase_orders")).map(
        (d) => d.id
      )
    ).toEqual(["md1", "md2"]);

    // Value validation uses the writing tenant's effective set:
    // A may omit the (for A optional) warranty and must use A's
    // region options; B still owes the shared required number and
    // does not know A's field at all.
    await svc.setValues(scopeA, "purchase_orders", 1, { region: "north" });
    await expect(
      svc.setValues(scopeA, "purchase_orders", 1, { region: "east" })
    ).rejects.toThrow(MetadataValidationError);
    await expect(
      svc.setValues(scopeB, "purchase_orders", 1, { region: "north" })
    ).rejects.toThrow(/Unknown metadata field/);
    await expect(
      svc.setValues(scopeB, "purchase_orders", 1, {})
    ).rejects.toThrow(/required/);
    // A's text shadow accepts text B's number shape rejects.
    await svc.setValues(scopeA, "purchase_orders", 2, {
      warrantyMonths: "lifetime",
    });
    await expect(
      svc.setValues(scopeB, "purchase_orders", 2, {
        warrantyMonths: "lifetime",
      })
    ).rejects.toThrow(/valid number/);
  });

  it("isolation: cross-tenant get/update/delete absent, id reuse conflicts, shared not tenant-writable", async () => {
    const svc = setup();
    await svc.defineField(SYSTEM_TENANT_SCOPE, warranty);
    await svc.defineField(scopeA, {
      id: "md-a",
      resource: "purchase_orders",
      name: "region",
      label: "Region",
      type: "text",
    });
    // B cannot see or touch A's definition; A cannot write shared.
    expect(await svc.getDefinition(scopeB, "md-a")).toBeUndefined();
    expect(
      await svc.updateDefinition(scopeB, "md-a", { label: "Hijack" })
    ).toBeUndefined();
    expect(await svc.deleteDefinition(scopeB, "md-a")).toBe(false);
    expect(
      await svc.updateDefinition(scopeA, "md1", { label: "Hijack" })
    ).toBeUndefined();
    expect(await svc.deleteDefinition(scopeA, "md1")).toBe(false);
    // Operator cannot update/delete a tenant's definition either.
    expect(
      await svc.updateDefinition(SYSTEM_TENANT_SCOPE, "md-a", { label: "Op" })
    ).toBeUndefined();
    expect(await svc.deleteDefinition(SYSTEM_TENANT_SCOPE, "md-a")).toBe(false);
    // Id reuse across owners conflicts (409), never overwrites.
    await expect(
      svc.defineField(scopeB, {
        id: "md-a",
        resource: "purchase_orders",
        name: "other",
        label: "Other",
        type: "text",
      })
    ).rejects.toThrow(/already exists under another tenant/);
    await expect(
      svc.defineField(scopeA, { ...warranty, name: "other" })
    ).rejects.toThrow(/already exists under another tenant/);
    // A tenant scope cannot stamp another tenant.
    await expect(
      svc.defineField(scopeA, {
        id: "md-x",
        tenantId: "tenant-b",
        resource: "purchase_orders",
        name: "other",
        label: "Other",
        type: "text",
      })
    ).rejects.toThrow(/does not match/);
    // Scope-less definition calls in multi mode fail loud.
    await expect(svc.listDefinitions()).rejects.toThrow(/scope is required/);
    await expect(svc.defineField(warranty)).rejects.toThrow(
      /scope is required/
    );
  });

  it("seed via system scope with tenantId registers that tenant's definition", async () => {
    const svc = setup();
    const created = await svc.defineField(SYSTEM_TENANT_SCOPE, {
      id: "md-seeded-a",
      tenantId: "tenant-a",
      resource: "purchase_orders",
      name: "region",
      label: "Region",
      type: "text",
    });
    expect(created.tenantId).toBe("tenant-a");
    expect(await svc.listDefinitions(scopeA, "purchase_orders")).toHaveLength(1);
    expect(await svc.listDefinitions(scopeB, "purchase_orders")).toHaveLength(0);
    expect(
      await svc.listDefinitions(SYSTEM_TENANT_SCOPE, "purchase_orders")
    ).toHaveLength(0);
  });
});

describe("single mode: definitions are just definitions", () => {
  function singleSetup() {
    return createMetadataService({
      definitions: createMemoryMetadataDefinitionStore(),
      values: {
        purchase_orders: createMemoryMetadataValueStore("purchase_orders"),
      },
      tenancy: { mode: "single" },
    });
  }

  it("scope-less definition calls, no tenant concepts, values validate", async () => {
    const svc = singleSetup();
    const created = await svc.defineField(warranty);
    expect(created.tenantId).toBeUndefined();
    expect(await svc.listDefinitions()).toHaveLength(1);
    expect(await svc.listDefinitions("purchase_orders")).toHaveLength(1);
    expect((await svc.getDefinition("md1"))?.name).toBe("warrantyMonths");
    expect((await svc.validate("purchase_orders", {})).valid).toBe(false);
    expect(
      (await svc.validate("purchase_orders", { warrantyMonths: 12 })).valid
    ).toBe(true);
    const updated = await svc.updateDefinition("md1", { label: "Warranty" });
    expect(updated?.label).toBe("Warranty");
    expect(await svc.deleteDefinition("md1")).toBe(true);
    expect(await svc.listDefinitions()).toHaveLength(0);
  });

  it("tenantId and tenant scopes are rejected loudly, never stripped", async () => {
    const svc = singleSetup();
    await expect(
      svc.defineField({ ...warranty, tenantId: "tenant-a" })
    ).rejects.toThrow(MetadataValidationError);
    await expect(svc.defineField(scopeA, warranty)).rejects.toThrow(
      /single-tenant/
    );
    await expect(svc.listDefinitions(scopeA)).rejects.toThrow(/single-tenant/);
  });
});
