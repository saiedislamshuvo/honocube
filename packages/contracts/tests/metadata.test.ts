import { describe, it, expect } from "vitest";
import {
  effectiveDefinitions,
  validateMetadataDefinition,
  type MetadataFieldDefinition,
} from "../src/metadata.js";

const shared: MetadataFieldDefinition[] = [
  {
    id: "s1",
    resource: "companies",
    name: "employees",
    label: "Employees",
    type: "number",
    position: 1,
  },
  {
    id: "s2",
    resource: "companies",
    name: "tier",
    label: "Tier",
    type: "select",
    options: ["a", "b"],
    position: 2,
  },
];

describe("effectiveDefinitions overlay", () => {
  it("tenant definition shadows shared by (resource, name); shared still applies otherwise", () => {
    const tenant: MetadataFieldDefinition[] = [
      {
        id: "t1",
        tenantId: "ws-1",
        resource: "companies",
        name: "tier",
        label: "Workspace Tier",
        type: "select",
        options: ["gold", "silver"],
        position: 2,
      },
      {
        id: "t2",
        tenantId: "ws-1",
        resource: "companies",
        name: "region",
        label: "Region",
        type: "text",
        position: 3,
      },
    ];
    const effective = effectiveDefinitions(shared, tenant);
    expect(effective.map((d) => d.id)).toEqual(["s1", "t1", "t2"]);
    expect(effective[1].label).toBe("Workspace Tier");
    expect(effective[1].options).toEqual(["gold", "silver"]);
    // Same name on another resource does not shadow.
    const other = effectiveDefinitions(shared, [
      { ...tenant[0], id: "t3", resource: "people" },
    ]);
    expect(other.map((d) => d.id)).toContain("s2");
    expect(other).toHaveLength(3);
    // No tenant definitions: the shared set as-is.
    expect(effectiveDefinitions(shared, []).map((d) => d.id)).toEqual([
      "s1",
      "s2",
    ]);
  });
});

describe("validateMetadataDefinition tenantId", () => {
  const base = {
    id: "d1",
    resource: "companies",
    name: "employees",
    label: "Employees",
    type: "number" as const,
  };
  it("absent = shared/plain; present must be a real tenant id", () => {
    expect(validateMetadataDefinition(base).valid).toBe(true);
    expect(
      validateMetadataDefinition({ ...base, tenantId: "ws-1" }).valid
    ).toBe(true);
    expect(
      validateMetadataDefinition({ ...base, tenantId: "" }).errors.tenantId
    ).toBeTruthy();
    expect(
      validateMetadataDefinition({ ...base, tenantId: "__system__" }).errors
        .tenantId
    ).toBeTruthy();
    expect(
      validateMetadataDefinition({ ...base, tenantId: 42 as any }).errors
        .tenantId
    ).toBeTruthy();
  });
});
