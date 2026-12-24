/**
 * createMetadataPlugin — runtime metadata fields (RFC 0003 Phase 3.3).
 *
 * Mounts `/metadata*` admin routes and validates create/update payloads
 * through the kernel's `Plugin.validateWrite` seam.
 */

import type {
  Plugin,
  PluginContext,
  MetadataFieldDefinition,
  PluginAuthorizeContext,
  PluginTenancyOptions,
  RuntimeKind,
  RuntimeStateConfig,
} from "@honocube/contracts";
import {
  guardPluginApp,
  validateMetadata,
  requireTenant,
  tenantScopeMatches,
  scopeForEventTenant,
  singleTenantScope,
  SYSTEM_TENANT_SCOPE,
  isPluginTenantConflictError,
  assertStoreChoice,
} from "@honocube/contracts";
import type { MetadataFieldDefStore } from "./store.js";
import { isMetadataFieldDuplicateError } from "./store.js";

export interface MetadataPluginOptions {
  /**
   * Persistence port — required; there is no implicit in-memory
   * default (table-ports pattern, audit precedent). Pass the Drizzle
   * store from `@honocube/metadata/drizzle`, your own port
   * implementation, or `createMemoryMetadataFieldDefStore()` as an
   * explicit dev/test choice.
   */
  store: MetadataFieldDefStore;
  /** Seed definitions at boot (registered into the store). */
  definitions?: MetadataFieldDefinition[];
  /** Guards every /metadata route. */
  authorize?: (c: any, appContext: any, context: PluginAuthorizeContext) => boolean | Promise<boolean>;
  /** Tenant isolation (C4); default multi, `{mode:"single"}` opts out. */
  tenancy?: PluginTenancyOptions;
  /** Explicitly serve admin routes without authorization. Default: false (fail-closed). */
  public?: boolean;
  /** Declared deployment shape (P0.6); app-level runtime via PluginContext takes precedence. */
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
}

export function createMetadataPlugin(
  options: MetadataPluginOptions
): Plugin {
  if (!options?.store) {
    throw new Error(
      `createMetadataPlugin: store is required — there is no implicit ` +
        `in-memory default. Pass the Drizzle store from ` +
        `"@honocube/metadata/drizzle", your own port implementation, ` +
        `or createMemoryMetadataFieldDefStore() as an explicit dev/test choice.`
    );
  }
  if (options.tenancy?.mode !== "single") {
    for (const def of options.definitions ?? []) {
      if (!def.tenantId) {
        throw new Error(
          `Initial metadata field definition "${def.id}" has no tenantId. ` +
            'Set tenantId per definition, or opt into single-tenant mode with tenancy: { mode: "single" }.'
        );
      }
    }
  }
  const definitions = (options.definitions ?? []).map((def) =>
    !def.tenantId && options.tenancy?.mode === "single"
      ? { ...def, tenantId: singleTenantScope(options.tenancy).tenantId }
      : def
  );
  const store = options.store;
  // Seed definitions into the provided store (idempotent re-register
  // of the same id/tenant); awaited before validation and routes so
  // first use sees them. Seeding failures surface on first use.
  const seeded: Promise<void> = Promise.all(
    definitions.map((def) => store.create(def))
  ).then(() => undefined);
  seeded.catch(() => {});
  // Fail-fast defaults (P0.6): an explicitly passed memory store is
  // allowed with a warning under workers/node-multi; it is never
  // chosen implicitly.
  const assertStore = (runtime?: RuntimeKind, state?: RuntimeStateConfig) =>
    assertStoreChoice({ concern: "metadata.store", store, runtime, state });
  if (options.runtime !== undefined || options.state !== undefined) {
    assertStore(options.runtime, options.state);
  }

  const authorization = { authorize: options.authorize, public: options.public, message: "Unauthorized to manage metadata fields." };

  return {
    name: "metadata",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/metadata" }], validateWrite: true },
    permissions: ["metadata:manage"],
    authorization,

    async validateWrite(data, ctx) {
      await seeded;
      // Tenant-scoped (C4): only the writing tenant's definitions apply.
      // The kernel passes ctx.tenantId; in single mode an unstamped
      // write maps to the bucket. Unresolved in multi mode fails closed
      // when definitions exist, rather than applying another tenant's
      // (or global) definitions to the write.
      const scope = scopeForEventTenant(ctx.tenantId, options.tenancy);
      if (!scope) {
        const anyDefs = await store.list(SYSTEM_TENANT_SCOPE, ctx.resource);
        if (anyDefs.length > 0) {
          return {
            valid: false,
            errors: {
              _tenant:
                "tenant must be resolved to validate metadata fields; refusing to apply another tenant's definitions.",
            },
          };
        }
        return { valid: true };
      }
      // Only check keys present in the payload — partial updates must not
      // fail on untouched required fields.
      const defs = (await store.list(scope, ctx.resource)).filter((d) =>
        tenantScopeMatches(scope, d.tenantId)
      );
      if (!defs.length) return { valid: true };
      const provided = Object.fromEntries(
        Object.entries(data ?? {}).filter(([, v]) => v !== undefined)
      );
      return validateMetadata(
        defs.filter((d) => d.name in provided || (ctx.action === "create" && d.required)),
        { ...provided, ...(ctx.action === "create" ? {} : {}) }
      );
    },

    register(ctx: PluginContext) {
      assertStore(ctx.runtime ?? options.runtime, ctx.state ?? options.state);
      const api = guardPluginApp(ctx.app, authorization, "metadata");


      // Every route: requireTenant first (403 unresolved), then scoped
      // store ops; another tenant's definition is 404, id reuse 409,
      // update cannot re-stamp tenant (C4).

      api.get("/metadata", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const items = (await store.list(tenant.scope, c.req.query("collection"))).filter((d) =>
          tenantScopeMatches(tenant.scope, d.tenantId)
        );
        return c.json({ data: items, total: items.length });
      });

      api.post("/metadata", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json();
        if (!body.collection || !body.name || !body.label || !body.type) {
          return c.json({ error: "collection, name, label and type are required" }, 400);
        }
        const { tenantId: _bodyTenant, ...rest } = body;
        if (rest.id && (await store.get(rest.id, tenant.scope))) {
          return c.json({ error: "Metadata field id already exists", code: "TENANT_ID_CONFLICT" }, 409);
        }
        try {
          const created = await store.create({ ...rest, tenantId: tenant.tenantId }, tenant.scope);
          return c.json({ data: created }, 201);
        } catch (error: any) {
          if (isPluginTenantConflictError(error) || isMetadataFieldDuplicateError(error)) {
            return c.json({ error: error.message, code: error.code }, 409);
          }
          throw error;
        }
      });

      api.get("/metadata/:id", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const item = await store.get(c.req.param("id"), tenant.scope);
        if (!item || !tenantScopeMatches(tenant.scope, item.tenantId)) {
          return c.json({ error: "Metadata field not found" }, 404);
        }
        return c.json({ data: item });
      });

      api.put("/metadata/:id", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json();
        const { tenantId: _bodyTenant, ...rest } = body ?? {};
        let updated;
        try {
          updated = await store.update(c.req.param("id"), rest, tenant.scope);
        } catch (error: any) {
          if (isMetadataFieldDuplicateError(error)) {
            return c.json({ error: error.message, code: error.code }, 409);
          }
          throw error;
        }
        if (!updated || !tenantScopeMatches(tenant.scope, updated.tenantId)) {
          return c.json({ error: "Metadata field not found" }, 404);
        }
        return c.json({ data: updated });
      });

      api.delete("/metadata/:id", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const existing = await store.get(c.req.param("id"), tenant.scope);
        if (!existing || !tenantScopeMatches(tenant.scope, existing.tenantId)) {
          return c.json({ error: "Metadata field not found" }, 404);
        }
        const removed = await store.delete(c.req.param("id"), tenant.scope);
        if (!removed) return c.json({ error: "Metadata field not found" }, 404);
        return c.json({ success: removed });
      });

      api.post("/metadata/validate", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json();
        const values = body.values || {};
        const defs = body.definitions ?? (await store.list(tenant.scope, body.collection)).filter(
          (d: MetadataFieldDefinition) => tenantScopeMatches(tenant.scope, d.tenantId)
        );
        return c.json(validateMetadata(defs, values));
      });
    },
  };
}
