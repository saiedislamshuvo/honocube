import React from "react";
import { describe, it, expect } from "vitest";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { defineCollection, defineApp, AppProvider, createApiClient } from "@honocube/core";
import { WorkflowActionBar } from "../src/views/workflow-action-bar.js";
import { ImportButton } from "../src/views/import-button.js";
import { CollectionMultiView } from "../src/views/multi-view.js";
import { ViewSwitcher } from "../src/views/view-switcher.js";

function makeCollection(methods?: any) {
  return defineCollection({
    name: "docs",
    label: "Docs",
    ...(methods ? { methods } : {}),
    fields: {
      title: { type: "text", label: "Title" },
      status: { type: "select", label: "Status", options: ["draft", "approved"] },
    },
    workflow: {
      field: "status",
      initial: "draft",
      actions: {
        approve: { from: "draft", to: "approved", label: "Approve", requireReason: true },
      },
    },
  } as any);
}

function render(node: React.ReactNode, collection: any) {
  const app = defineApp({ title: "T", apiBaseUrl: "https://api.example.com", collections: [collection] });
  const qc = new QueryClient();
  return renderToString(
    <QueryClientProvider client={qc}>
      <AppProvider app={app} client={createApiClient(app)}>
        {node}
      </AppProvider>
    </QueryClientProvider>
  );
}

describe("frontend contract alignment (app)", () => {
  it("workflow actions render only when the opt-in transition method is declared", () => {
    const record = { id: 1, title: "A", status: "draft", allowedActions: ["approve"] };
    const withMethod = makeCollection(["list", "detail", "create", "update", "delete", "transition"]);
    expect(render(<WorkflowActionBar collection={withMethod} record={record} />, withMethod)).toContain("Approve");

    const without = makeCollection(undefined);
    expect(render(<WorkflowActionBar collection={without} record={record} />, without)).not.toContain("Approve");
  });

  it("server allowedActions filters workflow buttons", () => {
    const collection = makeCollection(["list", "detail", "create", "update", "delete", "transition"]);
    const record = { id: 1, title: "A", status: "draft", allowedActions: [] as string[] };
    expect(render(<WorkflowActionBar collection={collection} record={record} />, collection)).not.toContain("Approve");
  });

  it("import button hidden unless import method declared and permitted", () => {
    const plain = makeCollection(undefined);
    expect(render(<ImportButton collection={plain} />, plain)).not.toContain("Import");
    const withImport = makeCollection(["list", "detail", "create", "update", "delete", "import"]);
    expect(render(<ImportButton collection={withImport} />, withImport)).toContain("Import");
  });

  it("removed view vocabulary is not offered or rendered as table-in-disguise", () => {
    const html = renderToString(
      <ViewSwitcher activeView={"table" as any} onViewChange={() => {}} availableViews={["table", "list"]} />
    );
    expect(html).not.toContain("Gantt");
    const collection = makeCollection(undefined);
    const multi = render(
      <CollectionMultiView collection={collection} availableViews={["gantt" as any, "list"]} />,
      collection
    );
    expect(multi).not.toContain("Gantt");
  });
});
