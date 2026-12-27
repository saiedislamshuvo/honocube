/**
 * createMediaPlugin — media assets: metadata + real uploads.
 *
 * Mounts `/media*` admin routes over the MediaAssetStore port. With a
 * `storage` adapter (S3/R2 presigned direct upload, or local disk
 * multipart) the upload flow is: request -> upload bytes -> confirm
 * (object verified) -> media_assets row. Without storage, assets can
 * still be registered by URL as before.
 */

import type { Plugin, PluginContext, PluginAuthorizeContext, PluginTenancyOptions, RuntimeKind, RuntimeStateConfig, StorageAdapter } from "@honocube/contracts";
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
  /**
   * Binary storage adapter (createS3Storage / createR2Storage /
   * createLocalStorage, or your own StorageAdapter). Enables the
   * upload routes; without it only URL registration works.
   */
  storage?: StorageAdapter;
  upload?: {
    /** Max file size in bytes. Default 25 MiB. */
    maxSizeBytes?: number;
    /** Allowed MIME types or prefixes ("image/"). Default: common media + documents. */
    allowedMimeTypes?: string[];
  };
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

      // --- Upload flow (storage adapter required) ---------------------
      const storage = options.storage;
      const maxSize = options.upload?.maxSizeBytes ?? 25 * 1024 * 1024;
      const allowed = options.upload?.allowedMimeTypes ?? [
        "image/", "video/", "audio/", "application/pdf", "text/plain", "text/csv",
        "application/zip", "application/msword",
        "application/vnd.openxmlformats-officedocument.",
      ];
      const mimeAllowed = (mime: string) =>
        allowed.some((a) => (a.endsWith("/") || a.endsWith(".") ? mime.startsWith(a) : mime === a));
      const safeFilename = (name: string) =>
        String(name).split(/[\\/]/).pop()!.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^\.+/, "") || "file";
      const newId = () =>
        `med_${typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`}`;
      const tenantPrefix = (tenantId: unknown) =>
        `${String(tenantId ?? "single").replace(/[^A-Za-z0-9._-]+/g, "-")}/`;
      const validateUpload = (filename: any, mimeType: any, size: any) => {
        if (!filename || !mimeType) return "filename and mimeType are required";
        if (!mimeAllowed(String(mimeType))) return `File type not allowed: ${mimeType}`;
        if (!(Number(size) > 0)) return "size must be greater than 0";
        if (Number(size) > maxSize) return `File too large: max ${maxSize} bytes`;
        return undefined;
      };
      const createAssetRow = async (tenant: any, input: any, storageKey: string, size: number) => {
        const id = newId();
        const isPrivate = Boolean(input.isPrivate);
        const url = !isPrivate && storage?.publicUrl ? storage.publicUrl(storageKey) : undefined;
        return store.create({
          id,
          filename: safeFilename(input.filename),
          mimeType: String(input.mimeType),
          size,
          url: url ?? `/media/${id}/download`,
          storageKey,
          isPrivate,
          collection: input.collection,
          recordId: input.recordId,
          tenantId: tenant.tenantId,
        } as MediaAsset, tenant.scope);
      };

      api.post("/media/uploads", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        if (!storage) return c.json({ error: "No storage adapter configured for uploads" }, 501);
        const body = await c.req.json().catch(() => ({}));
        const problem = validateUpload(body.filename, body.mimeType, body.size);
        if (problem) return c.json({ error: problem }, 400);
        const storageKey = `${tenantPrefix(tenant.tenantId)}${newId()}-${safeFilename(body.filename)}`;
        if (storage.createUploadUrl) {
          const upload = await storage.createUploadUrl({
            key: storageKey, contentType: String(body.mimeType), size: Number(body.size),
          });
          return c.json({ data: { storageKey, upload } });
        }
        return c.json({ data: { storageKey, upload: { url: "/media/uploads/direct", method: "POST", multipart: true } } });
      });

      api.post("/media/uploads/direct", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        if (!storage?.putObject) return c.json({ error: "Direct upload is not supported by this storage adapter" }, 501);
        const form = await c.req.formData().catch(() => null);
        const file = form?.get("file") as any;
        if (!file || typeof file.arrayBuffer !== "function") {
          return c.json({ error: "multipart field 'file' is required" }, 400);
        }
        const input = {
          filename: String(form.get("filename") || file.name || "file"),
          mimeType: String(form.get("mimeType") || file.type || "application/octet-stream"),
          collection: form.get("collection") || undefined,
          recordId: form.get("recordId") || undefined,
          isPrivate: form.get("isPrivate") === "true",
        };
        const bytes = new Uint8Array(await file.arrayBuffer());
        const problem = validateUpload(input.filename, input.mimeType, bytes.byteLength);
        if (problem) return c.json({ error: problem }, 400);
        const storageKey = `${tenantPrefix(tenant.tenantId)}${newId()}-${safeFilename(input.filename)}`;
        await storage.putObject({ key: storageKey, body: bytes, contentType: input.mimeType });
        const created = await createAssetRow(tenant, input, storageKey, bytes.byteLength);
        return c.json({ data: created }, 201);
      });

      api.post("/media/uploads/confirm", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        if (!storage) return c.json({ error: "No storage adapter configured for uploads" }, 501);
        const body = await c.req.json().catch(() => ({}));
        const problem = validateUpload(body.filename, body.mimeType, body.size);
        if (problem) return c.json({ error: problem }, 400);
        const storageKey = String(body.storageKey ?? "");
        if (!storageKey.startsWith(tenantPrefix(tenant.tenantId))) {
          return c.json({ error: "storageKey does not belong to this tenant" }, 403);
        }
        const head = await storage.headObject(storageKey);
        if (!head) return c.json({ error: "Uploaded object not found — upload the file first" }, 404);
        if (head.size !== Number(body.size)) {
          return c.json({ error: `Uploaded size ${head.size} does not match declared size ${body.size}` }, 400);
        }
        if (head.contentType && head.contentType !== String(body.mimeType)) {
          return c.json({ error: `Uploaded type ${head.contentType} does not match declared type ${body.mimeType}` }, 400);
        }
        const created = await createAssetRow(tenant, body, storageKey, head.size);
        return c.json({ data: created }, 201);
      });

      api.get("/media/:id/download", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const item = await store.get(c.req.param("id"), tenant.scope);
        if (!item || !tenantScopeMatches(tenant.scope, item.tenantId)) {
          return c.json({ error: "Media asset not found" }, 404);
        }
        if (item.storageKey && storage) {
          if (item.isPrivate && storage.createDownloadUrl) {
            return c.redirect(await storage.createDownloadUrl({ key: item.storageKey }));
          }
          if (!item.isPrivate && storage.publicUrl) {
            const url = storage.publicUrl(item.storageKey);
            if (url) return c.redirect(url);
          }
          if (storage.getObject) {
            const found = await storage.getObject(item.storageKey);
            if (!found) return c.json({ error: "Stored file not found" }, 404);
            return new Response(found.body as BodyInit, {
              headers: {
                "content-type": found.contentType ?? item.mimeType,
                "content-disposition": `inline; filename="${safeFilename(item.filename)}"`,
              },
            });
          }
          if (storage.createDownloadUrl) {
            return c.redirect(await storage.createDownloadUrl({ key: item.storageKey }));
          }
        }
        return c.redirect(item.url);
      });

      api.delete("/media/:id", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const existing = await store.get(c.req.param("id"), tenant.scope);
        if (!existing || !tenantScopeMatches(tenant.scope, existing.tenantId)) {
          return c.json({ error: "Media asset not found" }, 404);
        }
        if (existing.storageKey) {
          if (!storage) {
            return c.json({ error: "Asset has a stored file but no storage adapter is configured — refusing to orphan it" }, 409);
          }
          try {
            await storage.deleteObject(existing.storageKey);
          } catch (error: any) {
            return c.json({ error: `Stored file could not be deleted, asset kept: ${error?.message ?? error}` }, 502);
          }
        }
        const removed = await store.delete(c.req.param("id"), tenant.scope);
        if (!removed) return c.json({ error: "Media asset not found" }, 404);
        return c.json({ success: removed });
      });
    },
  };
}
