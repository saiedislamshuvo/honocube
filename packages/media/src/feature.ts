/**
 * createMediaFeature — media asset metadata (RFC 0003 Phase 3.6).
 *
 * Mounts `/media*` admin routes over the MediaAssetStore port. Binary
 * storage is the kernel's `AppStorage` port — this package only tracks
 * metadata and the bulk ZIP ingest.
 */

import type { Feature, FeatureContext } from "@honocube/contracts";
import type { MediaAssetStore, MediaAsset } from "./store.js";
import { createMemoryMediaAssetStore } from "./store.js";

export interface MediaFeatureOptions {
  store?: MediaAssetStore;
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
}

export function createMediaFeature(options: MediaFeatureOptions = {}): Feature {
  const store = options.store ?? createMemoryMediaAssetStore();

  return {
    name: "media",

    register(ctx: FeatureContext) {
      const api = ctx.app;
      (api as any).mediaAssetStore = store;

      const guard = async (c: any): Promise<Response | null> => {
        if (!options.authorize) return null;
        const appContext = c.get?.("appContext") || {};
        const ok = await options.authorize(c, appContext);
        return ok ? null : c.json({ error: "Unauthorized to manage media." }, 403);
      };

      api.get("/media", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const items = await store.list({
          collection: c.req.query("collection"),
          recordId: c.req.query("recordId"),
          tenantId: c.get?.("tenantId") || c.req.query("tenantId"),
        });
        return c.json({ data: items, total: items.length });
      });

      api.get("/media/:id", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const item = await store.get(c.req.param("id"));
        if (!item) return c.json({ error: "Media asset not found" }, 404);
        return c.json({ data: item });
      });

      api.post("/media", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const body = await c.req.json();
        if (!body.filename || !body.url) {
          return c.json({ error: "filename and url are required" }, 400);
        }
        const created = await store.create({
          ...body,
          mimeType: body.mimeType || "application/octet-stream",
          size: body.size ?? 0,
          tenantId: body.tenantId ?? c.get?.("tenantId"),
        } as MediaAsset);
        return c.json({ data: created }, 201);
      });

      api.delete("/media/:id", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        return c.json({ success: await store.delete(c.req.param("id")) });
      });
    },
  };
}
