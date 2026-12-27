import { describe, expect, it, vi } from "vitest";
import {
  defineCollection,
  formatCellValue,
  shiftDecimal,
  selectOptionOf,
  filterOperatorsFor,
  filterKey,
  parseFilterKey,
  localStorageSavedViews,
  kanbanMovePlan,
  relationEndpointFor,
  resolveRelationLabels,
  clearRelationLabelCache,
} from "../src/index.js";

describe("exact display formatting", () => {
  it("renders cents as dollars via minorUnits, never raw", () => {
    const field: any = { type: "currency", currencyCode: "USD", minorUnits: 2 };
    expect(formatCellValue(4_800_000, field)).toBe("$48,000.00");
    expect(formatCellValue(199, field)).toBe("$1.99");
    expect(formatCellValue(-505, field)).toBe("-$5.05");
    expect(formatCellValue(0, field)).toBe("$0.00");
  });

  it("keeps plain currency and decimal exact", () => {
    expect(
      formatCellValue("123456789012345678.90", {
        type: "decimal",
        currencyCode: "USD",
        scale: 2,
      } as any)
    ).toContain("123,456,789,012,345,678.90");
    expect(formatCellValue(50000, { type: "currency", currencyCode: "USD" } as any)).toBe(
      "$50,000.00"
    );
  });

  it("renders percent from points and fractions", () => {
    expect(formatCellValue(75, { type: "number", format: "percent" } as any)).toBe("75%");
    expect(
      formatCellValue(0.75, {
        type: "number",
        format: "percent",
        percentScale: "fraction",
      } as any)
    ).toBe("75%");
    expect(
      formatCellValue("12.5", { type: "decimal", format: "percent", scale: 1 } as any)
    ).toBe("12.5%");
  });

  it("shifts decimals by string arithmetic", () => {
    expect(shiftDecimal("4800000", -2)).toBe("48000.00");
    expect(shiftDecimal("0.75", 2)).toBe("75");
    expect(shiftDecimal("-5", -2)).toBe("-0.05");
    expect(shiftDecimal("abc", -2)).toBe("abc");
  });

  it("resolves select labels and colors", () => {
    const field: any = {
      type: "select",
      options: [
        { label: "Proposal", value: "PROPOSAL", color: "#f59e0b" },
        { label: "Won", value: "CUSTOMER", color: "#10b981" },
      ],
    };
    expect(formatCellValue("PROPOSAL", field)).toBe("Proposal");
    expect(selectOptionOf(field, "CUSTOMER")?.color).toBe("#10b981");
    expect(selectOptionOf(field, "NOPE")).toBeUndefined();
  });
});

describe("filter operators", () => {
  it("defaults by field type and honors config", () => {
    expect(filterOperatorsFor("amount", { type: "currency" } as any)).toEqual([
      "eq", "gt", "gte", "lt", "lte",
    ]);
    expect(filterOperatorsFor("name", { type: "text" } as any)).toEqual(["eq", "like"]);
    expect(filterOperatorsFor("stage", { type: "select", options: [] } as any)).toEqual(["eq"]);
    expect(
      filterOperatorsFor("amount", { type: "currency" } as any, {
        operators: { amount: ["gte", "lte"] },
      })
    ).toEqual(["gte", "lte"]);
    expect(
      filterOperatorsFor("name", { type: "text" } as any, { operators: ["eq"] })
    ).toEqual(["eq"]);
  });

  it("round-trips wire keys", () => {
    expect(filterKey("amount", "eq")).toBe("amount");
    expect(filterKey("amount", "gte")).toBe("amount__gte");
    expect(parseFilterKey("amount__gte")).toEqual({ field: "amount", operator: "gte" });
    expect(parseFilterKey("stage")).toEqual({ field: "stage", operator: "eq" });
  });
});

describe("saved views storage", () => {
  it("round-trips through localStorage and tolerates absence", () => {
    const store = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    };
    try {
      localStorageSavedViews.save("opportunities", [
        { id: "v1", name: "Big deals", filters: { amountCents__gte: "1000000" } },
      ]);
      expect(localStorageSavedViews.load("opportunities")).toEqual([
        { id: "v1", name: "Big deals", filters: { amountCents__gte: "1000000" } },
      ]);
      expect(localStorageSavedViews.load("other")).toEqual([]);
    } finally {
      delete (globalThis as any).localStorage;
    }
    expect(localStorageSavedViews.load("opportunities")).toEqual([]);
  });
});

describe("kanban move plan", () => {
  const workflow = {
    field: "status",
    actions: {
      release: { from: "draft", to: "released" },
      complete: { from: ["released", "in_progress"], to: "completed", requireReason: true },
    },
  };

  it("transitions on workflow boards, patches otherwise, blocks illegal drags", () => {
    expect(kanbanMovePlan({ workflow }, "status", "draft", "released", true)).toEqual({
      kind: "transition", action: "release", requireReason: false,
    });
    expect(kanbanMovePlan({ workflow }, "status", "released", "completed", true)).toEqual({
      kind: "transition", action: "complete", requireReason: true,
    });
    expect(kanbanMovePlan({ workflow }, "status", "draft", "completed", true).kind).toBe("blocked");
    expect(kanbanMovePlan({ workflow }, "status", "draft", "released", false).kind).toBe("blocked");
    expect(kanbanMovePlan({ workflow }, "priority", "low", "high", true)).toEqual({ kind: "patch" });
    expect(kanbanMovePlan({}, "status", "a", "b", false)).toEqual({ kind: "patch" });
  });
});

describe("relation labels", () => {
  const opportunities = defineCollection({
    name: "opportunities",
    endpoint: "/admin/opportunities",
    fields: {
      id: { type: "number", label: "ID" },
      name: { type: "text", label: "Name" },
      companyId: { type: "relation", label: "Company", target: "companies", labelKey: "name" },
    },
  } as any);
  const companies = defineCollection({
    name: "companies",
    endpoint: "/admin/companies",
    fields: { id: { type: "number", label: "ID" }, name: { type: "text", label: "Name" } },
  } as any);

  it("resolves endpoints: field, app target, sibling", () => {
    expect(
      relationEndpointFor(opportunities, { target: "companies", endpoint: "/x/co" }, [])
    ).toBe("/x/co");
    expect(
      relationEndpointFor(opportunities, { target: "companies" }, [companies])
    ).toBe("/admin/companies");
    expect(relationEndpointFor(opportunities, { target: "people" }, [])).toBe("/admin/people");
  });

  it("resolves labels from one list request, detail fallback, cache", async () => {
    clearRelationLabelCache();
    const get = vi.fn(async (path: string) => {
      if (path === "/admin/companies") {
        return { success: true, data: [{ id: 1, name: "Acme Corp" }] };
      }
      if (path === "/admin/companies/2") {
        return { success: true, data: { id: 2, name: "Globex" } };
      }
      throw new Error(`unexpected ${path}`);
    });
    const client: any = { get };
    const labels = await resolveRelationLabels(
      client,
      opportunities,
      [{ companyId: 1 }, { companyId: 2 }, { companyId: 1 }, { companyId: null }],
      [companies]
    );
    expect(labels).toEqual({ companyId: { "1": "Acme Corp", "2": "Globex" } });
    expect(get).toHaveBeenCalledTimes(2);

    // Cached: a second resolve for known ids makes no requests.
    get.mockClear();
    await resolveRelationLabels(client, opportunities, [{ companyId: 1 }], [companies]);
    expect(get).not.toHaveBeenCalled();
  });

  it("falls back to raw ids when lookups fail", async () => {
    clearRelationLabelCache();
    const client: any = { get: vi.fn(async () => { throw new Error("down"); }) };
    const labels = await resolveRelationLabels(
      client, opportunities, [{ companyId: 9 }], [companies]
    );
    expect(labels).toEqual({ companyId: { "9": "9" } });
  });
});
