import React from "react";
import { describe, it, expect, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { defineCollection, f } from "@honocube/core";
import { ImportDialog, ImportButton } from "../src/ui/index.js";

describe("Declarative CSV & TSV Import Dialog Engine", () => {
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

  it("renders ImportButton with icon and label", () => {
    const html = renderToString(
      <ImportButton collection={dummyCollection} label="Import Products" />
    );

    expect(html).toContain("Import Products");
    expect(html).toContain("<button");
  });

  it("renders ImportDialog in open state with template and upload components", () => {
    const html = renderToString(
      <ImportDialog
        open={true}
        onOpenChange={vi.fn()}
        collection={dummyCollection}
      />
    );

    expect(html).toContain("Import Products");
    expect(html).toContain("Download Template");
    expect(html).toContain("Upload CSV or Tabular File");
    expect(html).toContain("1. Upload");
    expect(html).toContain("2. Map");
    expect(html).toContain("3. Preview");
    expect(html).toContain("4. Finish");
  });

  it("renders closed dialog as empty string", () => {
    const html = renderToString(
      <ImportDialog
        open={false}
        onOpenChange={vi.fn()}
        collection={dummyCollection}
      />
    );

    expect(html).toBe("");
  });

});
