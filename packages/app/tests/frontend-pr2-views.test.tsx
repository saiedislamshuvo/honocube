import React from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  defineApp,
  defineCollection,
  AppProvider,
  KanbanView,
  CalendarView,
  TableView,
  queryKeys,
} from "../src/index.js";

/**
 * PR2 frontend proof at the view layer: relation labels instead of
 * raw ids, cents/percent/select-color display, calendar end-date
 * spanning, saved-views affordance. Kanban drag execution (workflow
 * transition vs PATCH vs blocked) is unit-tested as kanbanMovePlan
 * in @honocube/core; here the board rendering is asserted.
 */
describe("frontend PR2 views", () => {
  const opportunities = defineCollection({
    name: "opportunities",
    label: "Opportunities",
    endpoint: "/admin/opportunities",
    methods: ["list", "detail", "create", "update", "delete"],
    permissions: { list: true, detail: true, create: true, update: true, delete: true },
    fields: {
      id: { type: "number", label: "ID", readOnly: true },
      name: { type: "text", label: "Name" },
      companyId: { type: "relation", label: "Company", target: "companies", labelKey: "name" },
      stage: {
        type: "select",
        label: "Stage",
        options: [
          { label: "Proposal", value: "PROPOSAL", color: "#f59e0b" },
          { label: "Customer", value: "CUSTOMER", color: "#10b981" },
        ],
      },
      amountCents: { type: "currency", label: "Amount", currencyCode: "USD", minorUnits: 2 },
      probability: { type: "number", label: "Probability", format: "percent" },
      plannedStart: { type: "datetime", label: "Planned start" },
      plannedEnd: { type: "datetime", label: "Planned end" },
    },
    table: {
      columns: ["name", "companyId", "stage", "amountCents", "probability"],
      savedViews: [
        { id: "big", name: "Big deals", filters: { amountCents__gte: "1000000" } },
      ],
    },
    kanban: {
      groupBy: "stage",
      columnSummary: "sum",
      card: { title: "name", subtitle: "companyId", badge: "probability", value: "amountCents" },
    },
    calendar: { title: "name", start: "plannedStart", end: "plannedEnd", colorField: "stage" },
    filter: { allow: ["stage", "amountCents"], operators: { amountCents: ["gte", "lte"] } },
  } as any);

  const companies = defineCollection({
    name: "companies",
    label: "Companies",
    endpoint: "/admin/companies",
    fields: {
      id: { type: "number", label: "ID" },
      name: { type: "text", label: "Name" },
    },
  } as any);

  const app = defineApp({
    title: "CRM",
    apiBaseUrl: "https://api.example.com",
    collections: [opportunities, companies],
  } as any);

  const records = [
    {
      id: 1,
      name: "Acme — platform rollout",
      companyId: 7,
      stage: "PROPOSAL",
      amountCents: 4_800_000,
      probability: 75,
      plannedStart: "2026-11-10T09:00:00",
      plannedEnd: "2026-11-12T17:00:00",
    },
  ];

  function render(node: React.ReactNode, seed: (qc: QueryClient) => void) {
    const queryClient = new QueryClient();
    seed(queryClient);
    const client: any = { apiBaseUrl: "https://api.example.com", get: vi.fn() };
    return renderToString(
      <QueryClientProvider client={queryClient}>
        <AppProvider app={app} client={client}>
          {node}
        </AppProvider>
      </QueryClientProvider>
    );
  }

  it("kanban shows relation label, dollars not cents, percent badge, color dot", () => {
    const html = render(<KanbanView collection={opportunities} />, (qc) => {
      qc.setQueryData(queryKeys.collection.list("opportunities", { limit: 100 }), {
        success: true, data: records, meta: { total: 1 },
      });
      qc.setQueryData(
        ["honocube", "relation-labels", "opportunities", "companyId:7"],
        { companyId: { "7": "Acme Corp" } }
      );
    });
    expect(html).toContain("Acme Corp");
    expect(html).not.toContain(">7<");
    expect(html).toContain("$48,000.00");
    expect(html).not.toContain("4800000");
    expect(html).toContain("75%");
    expect(html).toContain("#f59e0b");
  });

  it("calendar spans start to end with continuation segments and color tint", () => {
    const html = render(
      <CalendarView collection={opportunities} initialDate={new Date(2026, 10, 1)} />,
      (qc) => {
        qc.setQueryData(queryKeys.collection.list("opportunities", { limit: 200 }), {
          success: true, data: records, meta: { total: 1 },
        });
      }
    );
    expect(html).toContain('data-segment="start"');
    expect(html).toContain('data-segment="middle"');
    expect(html).toContain('data-segment="end"');
    expect(html).toContain("#f59e0b26");
  });

  it("table shows relation label, formatted values, select color, saved views", () => {
    const html = render(<TableView collection={opportunities} />, (qc) => {
      qc.setQueryData(
        queryKeys.collection.list("opportunities", {
          page: 1, limit: 20, sort: undefined, order: undefined,
          search: undefined, filters: undefined, trashed: undefined,
        }),
        { success: true, data: records, meta: { total: 1, page: 1, limit: 20, totalPages: 1 } }
      );
      qc.setQueryData(
        ["honocube", "relation-labels", "opportunities", "companyId:7"],
        { companyId: { "7": "Acme Corp" } }
      );
    });
    expect(html).toContain("Acme Corp");
    expect(html).toContain("$48,000.00");
    expect(html).toContain("75%");
    expect(html).toContain("Proposal");
    expect(html).toContain("#f59e0b");
    expect(html).toContain('data-testid="saved-views-trigger"');
  });
});
