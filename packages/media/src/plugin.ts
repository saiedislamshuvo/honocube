/**
 * createMediaPlugin — media asset metadata (RFC 0003 Phase 3.6).
 *
 * Mounts `/media*` admin routes over the MediaAssetStore port. Binary
 * storage is the kernel's `AppStorage` port — this package only tracks
 * metadata and the bulk ZIP ingest.
 */

import type { Plugin, PluginContext } from "@honocube/contracts";
import { guardPluginApp } from "@honocube/contracts";
import type { MediaAssetStore, MediaAsset } from "./store.js";
import { createMemoryMediaAssetStore } from "./store.js";

export interface MediaPluginOptions {
  store?: MediaAssetStore;
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
  /** Explicitly serve admin routes without authorization. Default: false (fail-closed). */
  public?: boolean;
}

/** Tenant scope comes from resolved request context only — never query/body. */
const resolvedTenantId = (c: any): string | undefined => {
  const appContext = c.get?.("appContext") || {};
  const value =
    c.get?.("tenantId") ?? appContext.tenantId ?? appContext.tenant?.id ?? appContext.user?.tenantId;
  return value != null ? String(value) : undefined;
};

export function createMediaPlugin(options: MediaPluginOptions = {}): Plugin {
  const store = options.store ?? createMemoryMediaAssetStore();

  const authorization = { authorize: options.authorize, public: options.public, message: "Unauthorized to manage media." };

  return {
    name: "media",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/media" }] },
    permissions: ["media:manage"],
    authorization,

    register(ctx: PluginContext) {
      const api = guardPluginApp(ctx.app, authorization, "media");
      (api as any).mediaAssetStore = store;


      api.get("/media", async (c: any) => {
        const items = await store.list({
          collection: c.req.query("collection"),
          recordId: c.req.query("recordId"),
          tenantId: resolvedTenantId(c),
        });
        return c.json({ data: items, total: items.length });
      });

      api.get("/media/:id", async (c: any) => {
        const item = await store.get(c.req.param("id"));
        if (!item) return c.json({ error: "Media asset not found" }, 404);
        return c.json({ data: item });
      });

      api.post("/media", async (c: any) => {
        const body = await c.req.json();
        if (!body.filename || !body.url) {
          return c.json({ error: "filename and url are required" }, 400);
        }
        const created = await store.create({
          ...body,
          mimeType: body.mimeType || "application/octet-stream",
          size: body.size ?? 0,
          tenantId: resolvedTenantId(c),
        } as MediaAsset);
        return c.json({ data: created }, 201);
      });

      api.delete("/media/:id", async (c: any) => {
        return c.json({ success: await store.delete(c.req.param("id")) });
      });
    },
  };
}
