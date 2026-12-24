import React from "react";
import { describe, it, expect, vi } from "vitest";
import { renderToString } from "react-dom/server";
import {
  MetadataManagerDialog,
  MetadataFormSection,
} from "../src/index.js";
import type { MetadataFieldDefinition } from "@honocube/core";

describe("Metadata Fields UI Components (Issue #141)", () => {
  const mockMetadata: MetadataFieldDefinition[] = [
    {
      id: "cf-1",
      collection: "orders",
      name: "serialNumber",
      label: "Serial Number",
      type: "text",
      required: true,
      placeholder: "SN-000",
    },
    {
      id: "cf-2",
      collection: "orders",
      name: "warrantyPeriod",
      label: "Warranty (Years)",
      type: "number",
      defaultValue: 2,
    },
    {
      id: "cf-3",
      collection: "orders",
      name: "rushDelivery",
      label: "Rush Delivery",
      type: "boolean",
    },
    {
      id: "cf-4",
      collection: "orders",
      name: "channelSource",
      label: "Channel Source",
      type: "select",
      options: ["Direct", "Partner", "Affiliate"],
    },
  ];

  it("renders MetadataManagerDialog safely in SSR when open", () => {
    const html = renderToString(
      <MetadataManagerDialog
        open={true}
        onOpenChange={vi.fn()}
        collectionName="orders"
        metadata={mockMetadata}
        onSaveField={vi.fn()}
        onDeleteField={vi.fn()}
      />
    );

    expect(html).toContain("data-testid=\"metadata-manager-dialog\"");
    expect(html).toContain("Manage Metadata Fields for orders");
  });

  it("renders nothing when MetadataManagerDialog is closed", () => {
    const html = renderToString(
      <MetadataManagerDialog
        open={false}
        onOpenChange={vi.fn()}
        collectionName="orders"
      />
    );

    expect(html).toBe("");
  });

  it("renders MetadataFormSection with varied input types and error messages", () => {
    const html = renderToString(
      <MetadataFormSection
        metadata={mockMetadata}
        values={{
          serialNumber: "SN-9988",
          warrantyPeriod: 3,
          rushDelivery: true,
          channelSource: "Direct",
        }}
        onChange={vi.fn()}
        errors={{
          serialNumber: "Serial number already registered",
        }}
      />
    );

    expect(html).toContain("data-testid=\"metadata-form-section\"");
    expect(html).toContain("Serial Number");
    expect(html).toContain("Warranty (Years)");
    expect(html).toContain("Rush Delivery");
    expect(html).toContain("Channel Source");
    expect(html).toContain("Serial number already registered");
    expect(html).toContain("SN-9988");
  });

  it("renders null when metadata list is empty in MetadataFormSection", () => {
    const html = renderToString(
      <MetadataFormSection
        metadata={[]}
        values={{}}
        onChange={vi.fn()}
      />
    );

    expect(html).toBe("");
  });
});
