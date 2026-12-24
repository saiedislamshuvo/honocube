/**
 * createCustomFieldsPlugin — runtime custom fields (RFC 0003 Phase 3.3).
 *
 * Mounts `/custom-fields*` admin routes and validates create/update payloads
 * through the kernel's `Plugin.validateWrite` seam.
 */

import type {
  Plugin,
  PluginContext,
  CustomFieldDefinition,
  PluginAuthorizeContext,
  PluginTenancyOptions,
  RuntimeKind,
  RuntimeStateConfig,
} from "@honocube/contracts";
import {
  guardPluginApp,
  validateCustomFields,
  requireTenant,
  tenantScopeMatches,
  scopeForEventTenant,
  singleTenantScope,
  SYSTEM_TENANT_SCOPE,
  isPluginTenantConflictError,
  assertStoreChoice,
} from "@honocube/contracts";
import type { CustomFieldDefStore } from "./store.js";
import { isCustomFieldDuplicateError } from "./store.js";

export interface CustomFieldsPluginOptions {
  /**
   * Persistence port — required; there is no implicit in-memory
   * default (table-ports pattern, audit precedent). Pass the Drizzle
   * store from `@honocube/custom-fields/drizzle`, your own port
   * implementation, or `createMemoryCustomFieldDefStore()` as an
   * explicit dev/test choice.
   */
  store: CustomFieldDefStore;
  /** Seed definitions at boot (registered into the store). */
  definitions?: CustomFieldDefinition[];
  /** Guards every /custom-fields route. */
  authorize?: (c: any, appContext: any, context: PluginAuthorizeContext) => boolean | Promise<boolean>;
  /** Tenant isolation (C4); default multi, `{mode:"single"}` opts out. */
  tenancy?: PluginTenancyOptions;
  /** Explicitly serve admin routes without authorization. Default: false (fail-closed). */
  public?: boolean;
  /** Declared deployment shape (P0.6); app-level runtime via PluginContext takes precedence. */
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
}

export function createCustomFieldsPlugin(
  options: CustomFieldsPluginOptions
): Plugin {
  if (!options?.store) {
    throw new Error(
      `createCustomFieldsPlugin: store is required — there is no implicit ` +
        `in-memory default. Pass the Drizzle store from ` +
        `"@honocube/custom-fields/drizzle", your own port implementation, ` +
        `or createMemoryCustomFieldDefStore() as an explicit dev/test choice.`
    );
  }
  if (options.tenancy?.mode !== "single") {
    for (const def of options.definitions ?? []) {
      if (!def.tenantId) {
        throw new Error(
          `Initial custom field definition "${def.id}" has no tenantId. ` +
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
    assertStoreChoice({ concern: "custom-fields.store", store, runtime, state });
  if (options.runtime !== undefined || options.state !== undefined) {
    assertStore(options.runtime, options.state);
  }

  const authorization = { authorize: options.authorize, public: options.public, message: "Unauthorized to manage custom fields." };

  return {
    name: "custom-fields",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/custom-fields" }], validateWrite: true },
    permissions: ["custom-fields:manage"],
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
                "tenant must be resolved to validate custom fields; refusing to apply another tenant's definitions.",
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
      return validateCustomFields(
        defs.filter((d) => d.name in provided || (ctx.action === "create" && d.required)),
        { ...provided, ...(ctx.action === "create" ? {} : {}) }
      );
    },

    register(ctx: PluginContext) {
      assertStore(ctx.runtime ?? options.runtime, ctx.state ?? options.state);
      const api = guardPluginApp(ctx.app, authorization, "custom-fields");


      // Every route: requireTenant first (403 unresolved), then scoped
      // store ops; another tenant's definition is 404, id reuse 409,
      // update cannot re-stamp tenant (C4).

      api.get("/custom-fields", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const items = (await store.list(tenant.scope, c.req.query("collection"))).filter((d) =>
          tenantScopeMatches(tenant.scope, d.tenantId)
        );
        return c.json({ data: items, total: items.length });
      });

      api.post("/custom-fields", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json();
        if (!body.collection || !body.name || !body.label || !body.type) {
          return c.json({ error: "collection, name, label and type are required" }, 400);
        }
        const { tenantId: _bodyTenant, ...rest } = body;
        if (rest.id && (await store.get(rest.id, tenant.scope))) {
          return c.json({ error: "Custom field id already exists", code: "TENANT_ID_CONFLICT" }, 409);
        }
        try {
          const created = await store.create({ ...rest, tenantId: tenant.tenantId }, tenant.scope);
          return c.json({ data: created }, 201);
        } catch (error: any) {
          if (isPluginTenantConflictError(error) || isCustomFieldDuplicateError(error)) {
            return c.json({ error: error.message, code: error.code }, 409);
          }
          throw error;
        }
      });

      api.get("/custom-fields/:id", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const item = await store.get(c.req.param("id"), tenant.scope);
        if (!item || !tenantScopeMatches(tenant.scope, item.tenantId)) {
          return c.json({ error: "Custom field not found" }, 404);
        }
        return c.json({ data: item });
      });

      api.put("/custom-fields/:id", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json();
        const { tenantId: _bodyTenant, ...rest } = body ?? {};
        let updated;
        try {
          updated = await store.update(c.req.param("id"), rest, tenant.scope);
        } catch (error: any) {
          if (isCustomFieldDuplicateError(error)) {
            return c.json({ error: error.message, code: error.code }, 409);
          }
          throw error;
        }
        if (!updated || !tenantScopeMatches(tenant.scope, updated.tenantId)) {
          return c.json({ error: "Custom field not found" }, 404);
        }
        return c.json({ data: updated });
      });

      api.delete("/custom-fields/:id", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const existing = await store.get(c.req.param("id"), tenant.scope);
        if (!existing || !tenantScopeMatches(tenant.scope, existing.tenantId)) {
          return c.json({ error: "Custom field not found" }, 404);
        }
        const removed = await store.delete(c.req.param("id"), tenant.scope);
        if (!removed) return c.json({ error: "Custom field not found" }, 404);
        return c.json({ success: removed });
      });

      api.post("/custom-fields/validate", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json();
        const values = body.values || {};
        const defs = body.definitions ?? (await store.list(tenant.scope, body.collection)).filter(
          (d: CustomFieldDefinition) => tenantScopeMatches(tenant.scope, d.tenantId)
        );
        return c.json(validateCustomFields(defs, values));
      });
    },
  };
}
