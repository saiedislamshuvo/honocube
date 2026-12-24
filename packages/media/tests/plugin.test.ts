import { SYSTEM_TENANT_SCOPE } from "@honocube/contracts";
import { describe, it, expect } from "vitest";
import { createApp } from "@honocube/api";
import { createMediaPlugin } from "../src/plugin.js";
import { createMemoryMediaAssetStore } from "../src/store.js";
import {
  extractZipArchive,
  matchMediaToRecords,
  createMockZipArchive,
  getMimeTypeFromFilename,
  extractIdentifierFromFilename,
} from "../src/zip-ingest.js";
import type { MediaAssetStore } from "../src/store.js";

describe("media — fflate zip ingest, stores, routes (Issue #246)", () => {
  it("extracts ZIP archives via fflate (no hand-rolled inflate)", async () => {
    const zip = createMockZipArchive([
      { name: "SKU-001_front.jpg", content: "front" },
      { name: "SKU-001_back.jpg", content: "back" },
      { name: "__MACOSX/junk", content: "x" },
      { name: "notes.txt", content: "n" },
    ]);
    const entries = await extractZipArchive(zip);
    // __MACOSX filtered; files parsed with identifiers
    expect(entries.map((e) => e.basename).sort()).toEqual([
      "SKU-001_back.jpg",
      "SKU-001_front.jpg",
      "notes.txt",
    ]);
    expect(entries.find((e) => e.basename === "SKU-001_front.jpg")!.identifier).toContain("SKU");
    expect(getMimeTypeFromFilename("a.jpg")).toBe("image/jpeg");
    expect(extractIdentifierFromFilename("SKU-001_front.jpg").identifier).toBeTruthy();
  });

  it("matches media to records by identifier", async () => {
    const zip = createMockZipArchive([{ name: "SKU-001.jpg", content: "a" }]);
    const entries = await extractZipArchive(zip);
    const result = matchMediaToRecords(
      entries,
      [{ id: 1, sku: "SKU-001" }, { id: 2, sku: "SKU-999" }],
      { identifierField: "sku", targetField: "image" }
    );
    expect(result.matchedFileCount).toBe(1);
    expect(result.matches[0].recordId).toBe(1);
  });

  it("mode 1+4: memory and custom MediaAssetStore ports", async () => {
    const store = createMemoryMediaAssetStore();
    store.create({ id: "m1", filename: "a.jpg", mimeType: "image/jpeg", size: 5, url: "/u/a.jpg" });
    expect(store.list(SYSTEM_TENANT_SCOPE)).toHaveLength(1);
    expect(store.get("m1", SYSTEM_TENANT_SCOPE)).toBeDefined();
    expect(store.delete("m1", SYSTEM_TENANT_SCOPE)).toBe(true);

    const custom: MediaAssetStore = createMemoryMediaAssetStore();
    expect(await custom.list(SYSTEM_TENANT_SCOPE)).toHaveLength(0);
  });

  it("serves /media admin routes and guards them", async () => {
    const app = createApp({ adapter: {} as any, plugins: [createMediaPlugin({ public: true, tenancy: { mode: "single" }, authorize: async () => true, store: createMemoryMediaAssetStore() })] });
    const api = app.defineApi({});
    const create = await api.request("/media", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ filename: "a.jpg", url: "/u/a.jpg", size: 3 }),
    });
    expect(create.status).toBe(201);
    expect(((await (await api.request("/media")).json()) as any).data).toHaveLength(1);
    expect((await api.request("/media/med_1")).status).toBe(404); // generated id differs

    const denyApp = createApp({ adapter: {} as any, plugins: [createMediaPlugin({ public: true, tenancy: { mode: "single" }, authorize: async () => false, store: createMemoryMediaAssetStore() })] });
    expect((await denyApp.defineApi({}).request("/media")).status).toBe(403);
  });

  it("registers nothing when no plugin is passed (Tier-1 boots clean)", async () => {
    const app = createApp({ adapter: {} as any });
    expect((await app.defineApi({}).request("/media")).status).toBe(404);
  });
});
