import React from "react";
import { describe, it, expect } from "vitest";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  defineCollection,
  defineApp,
  AppProvider,
  createApiClient,
  queryKeys,
} from "@honocube/core";
import { TableView } from "../src/views/table-view.js";
import { FormView } from "../src/views/form-view.js";
import { ImportButton } from "../src/views/import-button.js";
import { AuditTrailView } from "../src/views/audit-trail-view.js";
import { SidePanel } from "../src/views/side-panel.js";

function render(node: React.ReactNode, collection: any, seed?: (qc: QueryClient) => void) {
  const app = defineApp({
    title: "T",
    apiBaseUrl: "https://api.example.com",
    collections: [collection],
  });
  const qc = new QueryClient();
  seed?.(qc);
  return renderToString(
    <QueryClientProvider client={qc}>
      <AppProvider app={app} client={createApiClient(app)}>
        {node}
      </AppProvider>
    </QueryClientProvider>
  );
}

const baseFields = {
  title: { type: "text", label: "Title" },
  status: { type: "select", label: "Status", options: ["draft", "approved"] },
} as any;

function docsCollection(extra: any = {}) {
  return defineCollection({
    name: "docs",
    label: "Docs",
    fields: baseFields,
    workflow: {
      field: "status",
      initial: "draft",
      actions: { approve: { from: "draft", to: "approved", label: "Approve" } },
    },
    ...extra,
  } as any);
}

function seedList(qc: QueryClient, rows: any[]) {
  qc.setQueryData(
    queryKeys.collection.list("docs", {
      page: 1,
      limit: 20,
      sort: undefined,
      order: undefined,
      search: undefined,
      filters: undefined,
      trashed: undefined,
    }),
    {
      success: true,
      data: rows,
      meta: { total: rows.length, page: 1, limit: 20, totalPages: 1, hasNext: false, hasPrev: false },
    }
  );
}

describe("binding UI (phase 4)", () => {
  it("table: trash toggle, aggregate summary and row workflow actions only when opt-ins mounted", () => {
    const collection = docsCollection({
      methods: ["list", "detail", "create", "update", "delete", "transition", "restore", "aggregate", "batch-delete", "batch-transition"],
      softDelete: "deletedAt",
      aggregate: { metrics: ["count"] },
    });
    const html = render(<TableView collection={collection} options={{ syncUrl: false }} />, collection, (qc) => {
      seedList(qc, [{ id: 1, title: "A", status: "draft", allowedActions: ["approve"] }]);
      qc.setQueryData(
        queryKeys.collection.aggregate("docs", { metrics: ["count"], groupBy: undefined, q: undefined, filters: {} }),
        [{ count: 7 }]
      );
    });
    expect(html).toContain('data-testid="trash-toggle"');
    expect(html).toContain('data-testid="aggregate-summary"');
    expect(html).toContain("Count: 7");
    expect(html).toContain('data-testid="workflow-transition-approve"');
  });

  it("table: no trash/aggregate/workflow controls when opt-ins are not mounted; search hidden when search:false", () => {
    const collection = docsCollection({ search: false });
    const html = render(<TableView collection={collection} options={{ syncUrl: false }} />, collection, (qc) => {
      seedList(qc, [{ id: 1, title: "A", status: "draft", allowedActions: ["approve"] }]);
    });
    expect(html).not.toContain('data-testid="trash-toggle"');
    expect(html).not.toContain('data-testid="aggregate-summary"');
    expect(html).not.toContain('data-testid="workflow-transition-approve"');
    expect(html).not.toContain("Search Docs");
  });

  it("permissions presentation: import hide by default, disable and show are configurable", () => {
    const methods = ["list", "detail", "create", "update", "delete", "import"];
    const denied = { import: false };
    const hidden = docsCollection({ methods, permissions: denied });
    expect(render(<ImportButton collection={hidden} />, hidden)).not.toContain("import-button");

    const disabled = docsCollection({
      methods,
      permissions: denied,
      permissionPresentation: { import: "disable" },
    });
    const disabledHtml = render(<ImportButton collection={disabled} />, disabled);
    expect(disabledHtml).toContain("import-button");
    expect(disabledHtml).toContain("disabled");

    const shown = docsCollection({
      methods,
      permissions: denied,
      permissionPresentation: { import: "show" },
    });
    const shownHtml = render(<ImportButton collection={shown} />, shown);
    expect(shownHtml).toContain("import-button");
    expect(shownHtml).not.toContain('disabled=""');
  });

  it("form submit follows create presentation", () => {
    const hidden = docsCollection({ permissions: { create: false } });
    expect(render(<FormView collection={hidden} mode="create" />, hidden)).not.toContain("form-submit");

    const disabled = docsCollection({
      permissions: { create: false },
      permissionPresentation: "disable",
    });
    const html = render(<FormView collection={disabled} mode="create" />, disabled);
    expect(html).toContain("form-submit");
    expect(html).toContain("disabled");
  });

  it("audit trail and side panel fetch real entries when uncontrolled", () => {
    const collection = docsCollection();
    const seed = (qc: QueryClient) => {
      qc.setQueryData(queryKeys.collection.audit("docs", 1), [
        {
          id: 9,
          resource: "docs",
          recordId: 1,
          action: "transition",
          actorId: "user-1",
          diff: [{ field: "status", from: "draft", to: "approved" }],
          timestamp: new Date().toISOString(),
        },
      ]);
    };
    const trail = render(
      <AuditTrailView collection={collection} recordId={1} />,
      collection,
      seed
    );
    expect(trail).toContain("1 entry");
    const panel = render(
      <SidePanel collection={collection} recordId={1} />,
      collection,
      seed
    );
    expect(panel).toContain("transition");
  });
});
