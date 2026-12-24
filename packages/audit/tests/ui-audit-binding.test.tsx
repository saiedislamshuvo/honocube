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
import { AuditTrailView } from "../src/ui/index.js";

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

describe("audit UI binding", () => {
  it("audit trail fetches real entries when uncontrolled", () => {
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
  });
});
