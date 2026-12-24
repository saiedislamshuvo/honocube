/**
 * createMetadataPlugin — per-resource metadata (typed field
 * definitions + per-record values).
 *
 * A developer enables metadata per resource (`metadata: true` on the
 * resource config) and passes explicit stores here: one definitions
 * store plus one value store per enabled resource (its own
 * `<resource>_metadatas` table). Enabling a resource without a value
 * store fails fast at app assembly; there is no implicit in-memory
 * default. Mounts `/metadata*` routes (fail-closed authorization,
 * tenant-scoped) and validates a `metadata` object in resource
 * create/update payloads through the kernel's `Plugin.validateWrite`
 * seam. Persisting payload metadata is deliberately not implicit —
 * write values through the routes/service so the record id and
 * tenant are explicit (see the metadata guide).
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
  requireTenant,
  scopeForEventTenant,
  singleTenantScope,
  SYSTEM_TENANT_SCOPE,
  isPluginTenantConflictError,
  isMetadataValidationError,
  assertStoreChoice,
} from "@honocube/contracts";
import type { MetadataDefinitionStore, MetadataValueStore } from "./store.js";
import { isMetadataDefinitionDuplicateError } from "./store.js";
import {
  createMetadataService,
  isMetadataNotEnabledError,
  type MetadataService,
} from "./service.js";

export interface MetadataPluginOptions {
  /**
   * Definition persistence — required; no implicit in-memory default
   * (table-ports pattern). Pass the Drizzle store from
   * `@honocube/metadata/drizzle`, your own port implementation, or
   * `createMemoryMetadataDefinitionStore()` as an explicit dev/test
   * choice.
   */
  definitions: MetadataDefinitionStore;
  /**
   * One value store per metadata-enabled resource, keyed by resource
   * name — required and explicit. Every resource configured with
   * `metadata: true` must appear here or app assembly fails loudly.
   */
  values: Record<string, MetadataValueStore>;
  /** Seed definitions at boot (registered into the store). */
  seed?: MetadataFieldDefinition[];
  /** Guards every /metadata route. */
  authorize?: (c: any, appContext: any, context: PluginAuthorizeContext) => boolean | Promise<boolean>;
  /** Tenant isolation (C4); default multi, `{mode:"single"}` opts out. */
  tenancy?: PluginTenancyOptions;
  /** Explicitly serve routes without authorization. Default: false (fail-closed). */
  public?: boolean;
  /** Declared deployment shape (P0.6); app-level runtime via PluginContext takes precedence. */
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
}

export function createMetadataPlugin(options: MetadataPluginOptions): Plugin {
  // Service construction enforces the explicit-store contract loudly.
  const service: MetadataService = createMetadataService({
    definitions: options?.definitions,
    values: options?.values,
  });
  if (options.tenancy?.mode !== "single") {
    for (const def of options.seed ?? []) {
      if (!def.tenantId) {
        throw new Error(
          `Seed metadata definition "${def.id}" has no tenantId. ` +
            'Set tenantId per definition, or opt into single-tenant mode with tenancy: { mode: "single" }.'
        );
      }
    }
  }
  const seed = (options.seed ?? []).map((def) =>
    !def.tenantId && options.tenancy?.mode === "single"
      ? { ...def, tenantId: singleTenantScope(options.tenancy).tenantId }
      : def
  );
  for (const def of seed) {
    if (!service.isEnabled(def.resource)) {
      throw new Error(
        `Seed metadata definition "${def.id}" targets resource "${def.resource}", ` +
          "which has no value store registered — pass values: { " +
          `${def.resource}: <store> } or remove the seed.`
      );
    }
  }
  // Seed definitions into the provided store (idempotent re-register
  // of the same id/tenant); awaited before validation and routes so
  // first use sees them. Seeding failures surface on first use.
  const seeded: Promise<void> = Promise.all(
    seed.map((def) => options.definitions.create(def))
  ).then(() => undefined);
  seeded.catch(() => {});

  // Fail-fast defaults (P0.6): explicitly passed memory stores are
  // allowed with a warning under workers/node-multi; never implicit.
  const assertStores = (runtime?: RuntimeKind, state?: RuntimeStateConfig) => {
    assertStoreChoice({
      concern: "metadata.definitions",
      store: options.definitions,
      runtime,
      state,
    });
    for (const [resource, store] of Object.entries(options.values)) {
      assertStoreChoice({
        concern: `metadata.values.${resource}`,
        store,
        runtime,
        state,
      });
    }
  };
  if (options.runtime !== undefined || options.state !== undefined) {
    assertStores(options.runtime, options.state);
  }

  const authorization = {
    authorize: options.authorize,
    public: options.public,
    message: "Unauthorized to manage metadata.",
  };


  const errorResponse = (c: any, error: any) => {
    if (isMetadataValidationError(error)) {
      return c.json({ error: error.message, code: error.code, errors: error.errors }, 422);
    }
    if (isMetadataNotEnabledError(error)) {
      return c.json({ error: error.message, code: error.code }, 404);
    }
    if (isPluginTenantConflictError(error) || isMetadataDefinitionDuplicateError(error)) {
      return c.json({ error: error.message, code: error.code }, 409);
    }
    throw error;
  };

  return {
    name: "metadata",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/metadata" }], validateWrite: true },
    permissions: ["metadata:manage"],
    authorization,

    async validateWrite(data, ctx) {
      await seeded;
      // A registered value store is explicit enablement; when the
      // resource is composed through defineApi, assembly has already
      // verified metadata: true and the store agree.
      if (!service.isEnabled(ctx.resource)) return { valid: true };
      const payload = (data ?? {}) as Record<string, unknown>;
      const hasMetadata =
        "metadata" in payload &&
        payload.metadata !== undefined &&
        payload.metadata !== null;
      // Tenant-scoped (C4): only the writing tenant's definitions
      // apply. Unresolved in multi mode fails closed when definitions
      // exist or metadata was supplied, rather than applying another
      // tenant's (or global) definitions to the write.
      const scope = scopeForEventTenant(ctx.tenantId, options.tenancy);
      if (!scope) {
        const anyDefs = await service.listDefinitions(SYSTEM_TENANT_SCOPE, ctx.resource);
        if (anyDefs.length > 0 || hasMetadata) {
          return {
            valid: false,
            errors: {
              _tenant:
                "tenant must be resolved to validate metadata; refusing to apply another tenant's definitions.",
            },
          };
        }
        return { valid: true };
      }
      if (!hasMetadata) {
        // Required fields bite on create even without a metadata
        // object; partial updates without metadata are untouched.
        if (ctx.action !== "create") return { valid: true };
        return service.validate(scope, ctx.resource, {});
      }
      if (typeof payload.metadata !== "object" || Array.isArray(payload.metadata)) {
        return {
          valid: false,
          errors: { metadata: "metadata must be an object of field values." },
        };
      }
      const result = await service.validate(
        scope,
        ctx.resource,
        payload.metadata as Record<string, unknown>
      );
      // On update, absent required fields are not the patch's fault:
      // only supplied keys are checked (unknown/invalid still fail).
      if (ctx.action !== "create" && !result.valid) {
        const supplied = new Set(Object.keys(payload.metadata as object));
        const errors = Object.fromEntries(
          Object.entries(result.errors).filter(([field]) => supplied.has(field))
        );
        return { valid: Object.keys(errors).length === 0, errors };
      }
      return result;
    },

    register(ctx: PluginContext) {
      assertStores(ctx.runtime ?? options.runtime, ctx.state ?? options.state);
      // metadata: true without an explicit value store fails fast at
      // assembly — never a silent no-op or implicit memory table.
      for (const info of Object.values(ctx.resources ?? {})) {
        if (!info.metadata) continue;
        if (!service.isEnabled(info.name)) {
          throw new Error(
            `Resource "${info.name}" enables metadata: true but no metadata value store ` +
              `is registered for it. Pass values: { ${info.name}: ` +
              "createDrizzleMetadataValueStore({ db, table: " +
              `declareMetadataTable("${info.name}_metadatas"), resource: "${info.name}" }) } ` +
              "to createMetadataPlugin (and run the gist migration for that table), " +
              "or remove metadata: true from the resource."
          );
        }
      }
      const api = guardPluginApp(ctx.app, authorization, "metadata");

      // Every route: requireTenant first (403 unresolved), then
      // tenant-scoped service ops; another tenant's definition is
      // 404, id reuse 409, update cannot re-stamp tenant (C4).

      api.get("/metadata/definitions", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const items = await service.listDefinitions(
          tenant.scope,
          c.req.query("resource") || undefined
        );
        return c.json({ data: items, total: items.length });
      });

      api.post("/metadata/definitions", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json();
        const { tenantId: _bodyTenant, ...rest } = body ?? {};
        if (rest.id && (await service.getDefinition(tenant.scope, rest.id))) {
          return c.json({ error: "Metadata definition id already exists", code: "TENANT_ID_CONFLICT" }, 409);
        }
        try {
          const created = await service.defineField(tenant.scope, rest);
          return c.json({ data: created }, 201);
        } catch (error: any) {
          return errorResponse(c, error);
        }
      });

      api.get("/metadata/definitions/:id", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const item = await service.getDefinition(tenant.scope, c.req.param("id"));
        if (!item) return c.json({ error: "Metadata definition not found" }, 404);
        return c.json({ data: item });
      });

      api.put("/metadata/definitions/:id", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json();
        const { tenantId: _bodyTenant, ...rest } = body ?? {};
        try {
          const updated = await service.updateDefinition(
            tenant.scope,
            c.req.param("id"),
            rest
          );
          if (!updated) return c.json({ error: "Metadata definition not found" }, 404);
          return c.json({ data: updated });
        } catch (error: any) {
          return errorResponse(c, error);
        }
      });

      api.delete("/metadata/definitions/:id", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const removed = await service.deleteDefinition(tenant.scope, c.req.param("id"));
        if (!removed) return c.json({ error: "Metadata definition not found" }, 404);
        return c.json({ success: removed });
      });

      api.post("/metadata/validate", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json();
        try {
          return c.json(
            await service.validate(tenant.scope, body.resource, body.values ?? {})
          );
        } catch (error: any) {
          return errorResponse(c, error);
        }
      });

      // Values: /metadata/:resource/:recordId — only for resources
      // with a registered value store (404 otherwise, no leak of
      // which resources exist beyond the caller's authorization).
      api.get("/metadata/:resource/:recordId", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        try {
          const { values, record } = await service.getValues(
            tenant.scope,
            c.req.param("resource"),
            c.req.param("recordId")
          );
          return c.json({
            data: {
              resource: c.req.param("resource"),
              recordId: c.req.param("recordId"),
              values,
              updatedAt: record?.updatedAt,
            },
          });
        } catch (error: any) {
          return errorResponse(c, error);
        }
      });

      const writeValues = (mode: "set" | "patch") => async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json();
        const values = body?.values ?? body ?? {};
        try {
          const record =
            mode === "set"
              ? await service.setValues(
                  tenant.scope,
                  c.req.param("resource"),
                  c.req.param("recordId"),
                  values
                )
              : await service.patchValues(
                  tenant.scope,
                  c.req.param("resource"),
                  c.req.param("recordId"),
                  values
                );
          return c.json({ data: record });
        } catch (error: any) {
          return errorResponse(c, error);
        }
      };
      api.put("/metadata/:resource/:recordId", writeValues("set"));
      api.patch("/metadata/:resource/:recordId", writeValues("patch"));

      api.delete("/metadata/:resource/:recordId", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        try {
          const removed = await service.deleteValues(
            tenant.scope,
            c.req.param("resource"),
            c.req.param("recordId")
          );
          return c.json({ success: removed });
        } catch (error: any) {
          return errorResponse(c, error);
        }
      });
    },
  };
}
