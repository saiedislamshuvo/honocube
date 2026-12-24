import { describe, it, expect } from "vitest";
import {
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
    await svc.defineField(scopeA, warranty);
    await svc.defineField(scopeA, grade);
    expect(await svc.listDefinitions(scopeA, "purchase_orders")).toHaveLength(2);
    // Tenant B sees none of A's definitions.
    expect(await svc.listDefinitions(scopeB, "purchase_orders")).toHaveLength(0);

    // Required enforced on set; typed error carries field errors.
    await expect(svc.setValues(scopeA, "purchase_orders", 42, {})).rejects.toThrow(
      MetadataValidationError
    );
    const record = await svc.setValues(scopeA, "purchase_orders", 42, { warrantyMonths: 24 });
    expect(record.recordId).toBe("42");
    // Effective values fill the grade default.
    const got = await svc.getValues(scopeA, "purchase_orders", 42);
    expect(got.values).toEqual({ warrantyMonths: 24, grade: "a" });
    // B cannot read A's values (fail closed, defaults only from B defs: none).
    expect((await svc.getValues(scopeB, "purchase_orders", 42)).values).toEqual({});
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
      svc.defineField(scopeA, { ...warranty, id: "x", resource: "invoices" })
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
      svc.defineField(scopeA, { ...warranty, name: "bad name" })
    ).rejects.toThrow(MetadataValidationError);
    await svc.defineField(scopeA, warranty);
    await expect(
      svc.defineField(scopeA, { ...warranty, id: "md-other" })
    ).rejects.toThrow(/already exists/);
    // Same name under another tenant is a different definition.
    await svc.defineField(scopeB, { ...warranty, id: "md-b" });
    expect(await svc.listDefinitions(scopeB, "purchase_orders")).toHaveLength(1);
  });
});
