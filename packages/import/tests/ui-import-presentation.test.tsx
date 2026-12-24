import React from "react";
import { describe, it, expect } from "vitest";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  defineCollection,
  defineApp,
  AppProvider,
  createApiClient,
} from "@honocube/core";
import { ImportButton } from "../src/ui/index.js";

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

describe("import UI binding", () => {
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
  it("import button hidden unless import method declared and permitted", () => {
    const plain = docsCollection();
    expect(render(<ImportButton collection={plain} />, plain)).not.toContain("Import");
    const withImport = docsCollection({ methods: ["list", "detail", "create", "update", "delete", "import"] });
    expect(render(<ImportButton collection={withImport} />, withImport)).toContain("Import");
  });

});
