import React from "react";
import { describe, it, expect } from "vitest";
import { renderToString } from "react-dom/server";
import { ScanVerificationWidget, type VerificationItem } from "../src/index.js";

describe("ScanVerificationWidget Component", () => {
  const mockItems: VerificationItem[] = [
    {
      id: "item-1",
      name: "Industrial Pallet Jack 5000lb",
      sku: "SKU-PJ5000",
      barcode: "088219001234",
      expectedQuantity: 2,
      verifiedQuantity: 0,
    },
    {
      id: "item-2",
      name: "Polyurethane Wheel Replacement Set",
      sku: "SKU-WH200",
      barcode: "088219005678",
      expectedQuantity: 4,
      verifiedQuantity: 0,
    },
  ];

  it("renders verification table with progress bar and pending status badges", () => {
    const html = renderToString(
      <ScanVerificationWidget
        items={mockItems}
        title="Outbound Shipment Audit"
      />
    );

    expect(html).toContain('data-testid="scan-verification-widget"');
    expect(html).toContain("Outbound Shipment Audit");
    expect(html).toContain("Overall Verification Progress");
    expect(html).toContain("0 / 6 Units (0%)");
    expect(html).toContain('data-testid="verification-progress-bar"');
    expect(html).toContain("Industrial Pallet Jack 5000lb");
    expect(html).toContain("SKU-PJ5000");
    expect(html).toContain("088219001234");
    expect(html).toContain("PENDING");
    expect(html).toContain('data-testid="verification-camera-button"');
    expect(html).toContain('data-testid="verification-manual-input"');
  });

  it("renders completed state when all items are verified", () => {
    const completedItems: VerificationItem[] = [
      {
        id: "item-1",
        name: "Industrial Pallet Jack 5000lb",
        barcode: "088219001234",
        expectedQuantity: 2,
        verifiedQuantity: 2,
        status: "verified",
      },
    ];

    const html = renderToString(
      <ScanVerificationWidget items={completedItems} />
    );

    expect(html).toContain("2 / 2 Units (100%)");
    expect(html).toContain("VERIFIED");
    expect(html).toContain('data-testid="verification-complete-banner"');
    expect(html).toContain("All items fully picked and verified!");
  });
});
