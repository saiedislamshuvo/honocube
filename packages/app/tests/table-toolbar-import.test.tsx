import React from "react";
import { describe, it, expect, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { defineCollection, f } from "@honocube/core";
import { TableToolbar } from "../src/views/table-toolbar.js";

// The generic toolbar imports no plugin: import UI is a host slot
// (e.g. <ImportButton /> from "@honocube/import/ui").
describe("TableToolbar import slot", () => {
  const dummyCollection = defineCollection({
    name: "products",
    label: "Products",
    methods: ["list", "detail", "create", "update", "delete", "import"],
    fields: {
      name: f.text({ label: "Product Name" }),
      sku: f.text({ label: "SKU" }),
      price: f.number({ label: "Unit Price" }),
      category: f.text({ label: "Category" }),
    },
  });

  it("renders host importAction inside TableToolbar when showImport is true", () => {
    const mockSearch: any = { query: "", setQuery: vi.fn(), clearSearch: vi.fn() };
    const mockFilters: any = { activeFilters: {}, setFilter: vi.fn(), removeFilter: vi.fn(), clearFilters: vi.fn() };
    const mockVisibility: any = { columnVisibility: {}, toggleColumn: vi.fn() };
    const mockSelection: any = { selectedRowIds: {}, selectRow: vi.fn(), clearSelection: vi.fn() };

    const html = renderToString(
      <TableToolbar
        collection={dummyCollection}
        search={mockSearch}
        filters={mockFilters}
        visibility={mockVisibility}
        selection={mockSelection}
        showImport={true}
        importAction={<button type="button">Import</button>}
      />
    );

    expect(html).toContain("Import");
  });

  it("supports custom onImport handler in TableToolbar", () => {
    const mockSearch: any = { query: "", setQuery: vi.fn(), clearSearch: vi.fn() };
    const mockFilters: any = { activeFilters: {}, setFilter: vi.fn(), removeFilter: vi.fn(), clearFilters: vi.fn() };
    const mockVisibility: any = { columnVisibility: {}, toggleColumn: vi.fn() };
    const mockSelection: any = { selectedRowIds: {}, selectRow: vi.fn(), clearSelection: vi.fn() };
    const onImport = vi.fn();

    const html = renderToString(
      <TableToolbar
        collection={dummyCollection}
        search={mockSearch}
        filters={mockFilters}
        visibility={mockVisibility}
        selection={mockSelection}
        showImport={true}
        onImport={onImport}
      />
    );

    expect(html).toContain("Import");
  });
});
