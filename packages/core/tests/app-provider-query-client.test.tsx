import React from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";
import { defineApp, defineCollection, AppProvider, useApp } from "../src/index.js";

/**
 * Phase 3 runnable-frontend contract: AppProvider owns the
 * QueryClient setup. Collection hooks require one; a fresh app must
 * work with only <AppProvider>, a host QueryClientProvider must be
 * reused (never shadowed), and an explicit prop must win.
 */
const posts = defineCollection({
  name: "posts",
  endpoint: "/posts",
  fields: {
    id: { type: "number", label: "ID" },
    title: { type: "text", label: "Title", required: true },
  },
});

const app = defineApp({
  title: "Reference",
  apiBaseUrl: "http://localhost:3000",
  collections: [posts],
});

function Probe({ seen }: { seen: { fromHook?: QueryClient; fromContext?: QueryClient } }) {
  seen.fromHook = useQueryClient();
  seen.fromContext = useApp().queryClient;
  return <div>probe</div>;
}

describe("AppProvider QueryClient setup", () => {
  it("provides a default QueryClient when the host renders none", () => {
    const seen: { fromHook?: QueryClient; fromContext?: QueryClient } = {};
    const html = renderToString(
      <AppProvider app={app}>
        <Probe seen={seen} />
      </AppProvider>
    );
    expect(html).toContain("probe");
    expect(seen.fromHook).toBeInstanceOf(QueryClient);
    expect(seen.fromContext).toBe(seen.fromHook);
  });

  it("reuses an ancestor QueryClientProvider instead of shadowing it", () => {
    const host = new QueryClient();
    const seen: { fromHook?: QueryClient; fromContext?: QueryClient } = {};
    renderToString(
      <QueryClientProvider client={host}>
        <AppProvider app={app}>
          <Probe seen={seen} />
        </AppProvider>
      </QueryClientProvider>
    );
    expect(seen.fromHook).toBe(host);
    expect(seen.fromContext).toBe(host);
  });

  it("an explicit queryClient prop wins over an ancestor provider", () => {
    const host = new QueryClient();
    const explicit = new QueryClient();
    const seen: { fromHook?: QueryClient; fromContext?: QueryClient } = {};
    renderToString(
      <QueryClientProvider client={host}>
        <AppProvider app={app} queryClient={explicit}>
          <Probe seen={seen} />
        </AppProvider>
      </QueryClientProvider>
    );
    expect(seen.fromHook).toBe(explicit);
    expect(seen.fromContext).toBe(explicit);
  });
});
