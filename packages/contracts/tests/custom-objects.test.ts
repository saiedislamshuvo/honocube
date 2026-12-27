import { describe, it, expect } from "vitest";
import {
  applyCustomRecordQuery,
  effectiveCustomObjects,
  validateCustomObjectDefinition,
  validateCustomRecordValues,
  CustomObjectQueryError,
  type CustomObjectDefinition,
  type CustomRecord,
} from "../src/custom-objects.js";

const projects: CustomObjectDefinition = {
  id: "co1",
  name: "projects",
  label: "Project",
  pluralLabel: "Projects",
  fields: [
    { id: "f1", name: "title", label: "Title", type: "text", required: true },
    { id: "f2", name: "budget", label: "Budget", type: "number" },
    {
      id: "f3",
      name: "status",
      label: "Status",
      type: "select",
      options: ["open", "done"],
      defaultValue: "open",
    },
    { id: "f4", name: "active", label: "Active", type: "boolean" },
  ],
};

const record = (id: string, values: Record<string, unknown>, at = 0): CustomRecord => ({
  id,
  objectName: "projects",
  values,
  createdAt: at,
  updatedAt: at,
});

describe("custom object contracts", () => {
  it("validates object definitions: identifier name, unique non-reserved fields, typed fields", () => {
    expect(validateCustomObjectDefinition(projects).valid).toBe(true);
    expect(
      validateCustomObjectDefinition({ ...projects, name: "bad name" }).errors.name
    ).toMatch(/identifier/);
    expect(
      validateCustomObjectDefinition({ ...projects, fields: undefined as any })
        .errors.fields
    ).toMatch(/required/);
    const dup = validateCustomObjectDefinition({
      ...projects,
      fields: [projects.fields[0]!, projects.fields[0]!],
    });
    expect(dup.errors["fields.title"]).toMatch(/duplicate/);
    const reserved = validateCustomObjectDefinition({
      ...projects,
      fields: [{ id: "f9", name: "id", label: "Id", type: "text" }],
    });
    expect(reserved.errors["fields.id"]).toMatch(/reserved/);
    const badSelect = validateCustomObjectDefinition({
      ...projects,
      fields: [{ id: "f9", name: "stage", label: "Stage", type: "select" }],
    });
    expect(badSelect.errors["fields.stage.options"]).toMatch(/options/);
    const badType = validateCustomObjectDefinition({
      ...projects,
      fields: [
        { id: "f9", name: "owner", label: "Owner", type: "relation" as any },
      ],
    });
    expect(badType.errors["fields.owner.type"]).toMatch(/one of/);
  });

  it("validates record values: required, select options, unknown keys rejected", () => {
    expect(validateCustomRecordValues(projects, { title: "A" }).valid).toBe(true);
    expect(validateCustomRecordValues(projects, {}).errors.title).toMatch(/required/);
    expect(
      validateCustomRecordValues(projects, { title: "A", status: "nope" }).errors
        .status
    ).toMatch(/one of/);
    expect(
      validateCustomRecordValues(projects, { title: "A", typo: 1 }).errors.typo
    ).toMatch(/Unknown/);
    expect(
      validateCustomRecordValues(projects, { title: "A", budget: "abc" }).errors
        .budget
    ).toMatch(/number/);
  });

  it("effective objects: tenant shadows shared by name, others still apply", () => {
    const shared = [projects, { ...projects, id: "co2", name: "tasks", label: "Task" }];
    const own = [{ ...projects, id: "co3", tenantId: "tenant-a", label: "Our Project" }];
    const effective = effectiveCustomObjects(shared, own);
    expect(effective.map((o) => o.id)).toEqual(["co3", "co2"]);
    expect(effective[0]!.label).toBe("Our Project");
  });

  it("query: equality filter coerces by type, search, sort, pagination", () => {
    const rows = [
      record("r1", { title: "Alpha site", budget: 100, status: "open", active: true }, 1),
      record("r2", { title: "beta app", budget: 300, status: "done", active: false }, 2),
      record("r3", { title: "Alpha API", budget: 200, status: "open" }, 3),
    ];
    expect(
      applyCustomRecordQuery(projects, rows, { filter: { status: "open" } }).data.map(
        (r) => r.id
      )
    ).toEqual(["r1", "r3"]);
    // Query-string values coerce: "100" matches number 100, "true" boolean.
    expect(
      applyCustomRecordQuery(projects, rows, { filter: { budget: "100" } }).total
    ).toBe(1);
    expect(
      applyCustomRecordQuery(projects, rows, { filter: { active: "true" } }).data[0]!.id
    ).toBe("r1");
    expect(
      applyCustomRecordQuery(projects, rows, { search: "alpha" }).total
    ).toBe(2);
    expect(
      applyCustomRecordQuery(projects, rows, { sort: "budget", order: "desc" }).data.map(
        (r) => r.id
      )
    ).toEqual(["r2", "r3", "r1"]);
    const page = applyCustomRecordQuery(projects, rows, { limit: 2, offset: 2 });
    expect(page).toMatchObject({ total: 3, limit: 2, offset: 2 });
    expect(page.data.map((r) => r.id)).toEqual(["r3"]);
  });

  it("query fails loud: unknown filter/sort field, bad limit/order", () => {
    const rows = [record("r1", { title: "A" })];
    expect(() =>
      applyCustomRecordQuery(projects, rows, { filter: { nope: 1 } })
    ).toThrow(CustomObjectQueryError);
    expect(() =>
      applyCustomRecordQuery(projects, rows, { sort: "nope" })
    ).toThrow(/Cannot sort/);
    expect(() => applyCustomRecordQuery(projects, rows, { limit: 0 })).toThrow(
      /limit/
    );
    expect(() => applyCustomRecordQuery(projects, rows, { limit: 501 })).toThrow(
      /limit/
    );
    expect(() =>
      applyCustomRecordQuery(projects, rows, { order: "sideways" as any })
    ).toThrow(/order/);
    expect(() => applyCustomRecordQuery(projects, rows, { offset: -1 })).toThrow(
      /offset/
    );
  });
});
