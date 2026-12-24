/**
 * createMediaPlugin — media asset metadata (RFC 0003 Phase 3.6).
 *
 * Mounts `/media*` admin routes over the MediaAssetStore port. Binary
 * storage is the kernel's `AppStorage` port — this package only tracks
 * metadata and the bulk ZIP ingest.
 */

import type { Plugin, PluginContext, PluginAuthorizeContext, PluginTenancyOptions, RuntimeKind, RuntimeStateConfig } from "@honocube/contracts";
import {
  guardPluginApp,
  requireTenant,
  tenantScopeMatches,
  isPluginTenantConflictError,
  assertStoreChoice,
} from "@honocube/contracts";
import type { MediaAssetStore, MediaAsset } from "./store.js";
import { assertSafeMediaUrl, MediaUrlError } from "./store.js";

export interface MediaPluginOptions {
  /**
   * Persistence port — required; there is no implicit in-memory
   * default (table-ports pattern, audit precedent). Pass the Drizzle
   * store from `@honocube/media/drizzle`, your own port
   * implementation, or `createMemoryMediaAssetStore()` as an explicit
   * dev/test choice.
   */
  store: MediaAssetStore;
  authorize?: (c: any, appContext: any, context: PluginAuthorizeContext) => boolean | Promise<boolean>;
  /** Tenant isolation (C4); default multi, `{mode:"single"}` opts out. */
  tenancy?: PluginTenancyOptions;
  /** Explicitly serve admin routes without authorization. Default: false (fail-closed). */
  public?: boolean;
  /** Declared deployment shape (P0.6); app-level runtime via PluginContext takes precedence. */
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
}

export function createMediaPlugin(options: MediaPluginOptions): Plugin {
  if (!options?.store) {
    throw new Error(
      `createMediaPlugin: store is required — there is no implicit ` +
        `in-memory default. Pass the Drizzle store from ` +
        `"@honocube/media/drizzle", your own port implementation, ` +
        `or createMemoryMediaAssetStore() as an explicit dev/test choice.`
    );
  }
  const store = options.store;
  const assertStore = (runtime?: RuntimeKind, state?: RuntimeStateConfig) =>
    assertStoreChoice({ concern: "media.store", store, runtime, state });
  if (options.runtime !== undefined || options.state !== undefined) {
    assertStore(options.runtime, options.state);
  }

  const authorization = { authorize: options.authorize, public: options.public, message: "Unauthorized to manage media." };

  return {
    name: "media",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/media" }] },
    permissions: ["media:manage"],
    authorization,

    register(ctx: PluginContext) {
      assertStore(ctx.runtime ?? options.runtime, ctx.state ?? options.state);
      const api = guardPluginApp(ctx.app, authorization, "media");
      (api as any).mediaAssetStore = store;


      // Every route: requireTenant first (403 unresolved), then scoped
      // store ops; another tenant's asset is 404, id reuse 409, and
      // script-bearing URLs are rejected (C4).

      api.get("/media", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const items = (await store.list(tenant.scope, {
          collection: c.req.query("collection"),
          recordId: c.req.query("recordId"),
        })).filter((item) => tenantScopeMatches(tenant.scope, item.tenantId));
        return c.json({ data: items, total: items.length });
      });

      api.get("/media/:id", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const item = await store.get(c.req.param("id"), tenant.scope);
        if (!item || !tenantScopeMatches(tenant.scope, item.tenantId)) {
          return c.json({ error: "Media asset not found" }, 404);
        }
        return c.json({ data: item });
      });

      api.post("/media", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json();
        if (!body.filename || !body.url) {
          return c.json({ error: "filename and url are required" }, 400);
        }
        try {
          assertSafeMediaUrl(body.url);
        } catch (error: any) {
          if (error instanceof MediaUrlError) {
            return c.json({ error: error.message, code: error.code }, 400);
          }
          throw error;
        }
        const { tenantId: _bodyTenant, ...rest } = body;
        if (rest.id && (await store.get(rest.id, tenant.scope))) {
          return c.json({ error: "Media asset id already exists", code: "TENANT_ID_CONFLICT" }, 409);
        }
        try {
          const created = await store.create(
            {
              ...rest,
              mimeType: rest.mimeType || "application/octet-stream",
              size: rest.size ?? 0,
              tenantId: tenant.tenantId,
            } as MediaAsset,
            tenant.scope
          );
          return c.json({ data: created }, 201);
        } catch (error: any) {
          if (isPluginTenantConflictError(error)) {
            return c.json({ error: error.message, code: error.code }, 409);
          }
          if (error instanceof MediaUrlError) {
            return c.json({ error: error.message, code: error.code }, 400);
          }
          throw error;
        }
      });

      api.delete("/media/:id", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const existing = await store.get(c.req.param("id"), tenant.scope);
        if (!existing || !tenantScopeMatches(tenant.scope, existing.tenantId)) {
          return c.json({ error: "Media asset not found" }, 404);
        }
        const removed = await store.delete(c.req.param("id"), tenant.scope);
        if (!removed) return c.json({ error: "Media asset not found" }, 404);
        return c.json({ success: removed });
      });
    },
  };
}
