/**
 * createMetadataPlugin — per-resource metadata (typed field
 * definitions + per-record values).
 *
 * A developer enables metadata per resource (`metadata: true` on the
 * resource config) and passes explicit stores here: one definitions
 * store plus one value store per enabled resource (its own
 * `<resource>_metadatas` table). Enabling a resource without a value
 * store fails fast at app assembly; there is no implicit in-memory
 * default, and a store registered for a composed resource that did
 * not opt in with `metadata: true` fails assembly too — the resource
 * config is authoritative in both directions. Mounts `/metadata*`
 * routes (fail-closed authorization, tenant-scoped values) and
 * validates + persists a `metadata` object in resource create/update
 * payloads through the kernel's `validateWrite`/`writeSink` seams:
 * create replaces the record's values, update merges supplied keys
 * (`null` removes), in the same transaction/driver batch as the
 * record when the store can join it (the Drizzle store can; memory/
 * custom stores defer to after-commit). No second call is needed;
 * the routes/service remain for explicit reads and writes.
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
  MetadataValidationError,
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
  let seededSettled = false;
  void seeded.then(
    () => { seededSettled = true; },
    () => { seededSettled = true; }
  );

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
    capabilities: { routes: [{ prefix: "/metadata" }], validateWrite: true, writeSink: true },
    permissions: ["metadata:manage"],
    authorization,

    async validateWrite(data, ctx) {
      await seeded;
      // metadata: true is authoritative: a registered store alone
      // does not enable a resource that did not opt in (assembly
      // refuses that combination for composed resources). Direct
      // seam callers without the flag fall back to store enablement.
      const enabled = ctx.metadataEnabled ?? service.isEnabled(ctx.resource);
      if (!enabled) return { valid: true };
      if (!service.isEnabled(ctx.resource)) {
        throw new Error(
          `Resource "${ctx.resource}" enables metadata: true but no metadata value store ` +
            `is registered for it. Pass values: { ${ctx.resource}: <store> } ` +
            "to createMetadataPlugin, or remove metadata: true from the resource."
        );
      }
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

    // Enlists in the write batch (Drizzle store) or defers itself
    // (memory/custom store) via the kernel enlistment context.
    writeSinkEnlists: true,

    async writeSink(data, ctx, tx, _c, _appContext, enlistment) {
      // validateWrite already awaited seeding in prepare (outside the
      // transaction); only a direct seam call can arrive unsettled.
      if (!seededSettled) await seeded;
      const enabled = ctx.metadataEnabled ?? service.isEnabled(ctx.resource);
      if (!enabled) return;
      const payload = (data ?? {}) as Record<string, unknown>;
      if (
        !("metadata" in payload) ||
        payload.metadata === undefined ||
        payload.metadata === null
      ) {
        return; // No payload metadata: nothing to persist.
      }
      // Fail loud, never silently drop payload metadata.
      if (!service.isEnabled(ctx.resource)) {
        throw new Error(
          `Resource "${ctx.resource}" enables metadata: true but no metadata value store ` +
            `is registered for it. Pass values: { ${ctx.resource}: <store> } ` +
            "to createMetadataPlugin, or remove metadata: true from the resource. " +
            "Payload metadata was not persisted and the write was rolled back."
        );
      }
      if (typeof payload.metadata !== "object" || Array.isArray(payload.metadata)) {
        throw new MetadataValidationError({
          metadata: "metadata must be an object of field values.",
        });
      }
      const scope = scopeForEventTenant(ctx.tenantId, options.tenancy);
      if (!scope) {
        throw new Error(
          `Cannot persist metadata for resource "${ctx.resource}": tenant could not be ` +
            "resolved, and metadata values are tenant-scoped. Refusing to store them " +
            "under another tenant (or globally); the write was rolled back."
        );
      }
      const supplied = payload.metadata as Record<string, unknown>;
      const store = options.values[ctx.resource]!;
      const recordId = ctx.recordId;
      const merge = (current: Record<string, unknown>) => {
        const merged: Record<string, unknown> = { ...current };
        for (const [key, value] of Object.entries(supplied)) {
          if (value === null || value === undefined) delete merged[key];
          else merged[key] = value;
        }
        return merged;
      };
      const assertValid = async (values: Record<string, unknown>, inTx = false) => {
        // Inside the mutation transaction, definition reads go
        // through the tx-bound store: a second connection cannot be
        // served by single-connection drivers while the tx is open.
        const svc =
          inTx && options.definitions.inTransaction
            ? createMetadataService({
                definitions: options.definitions.inTransaction(tx),
                values: options.values,
              })
            : service;
        const result = await svc.validate(scope, ctx.resource, values);
        if (!result.valid) throw new MetadataValidationError(result.errors);
      };

      if (enlistment?.batch && store.enlistSetStatement) {
        // Same atomic driver batch as the record write. An update
        // merges over the currently stored values, read during batch
        // assembly; the upsert itself commits/rolls back with the
        // record statement.
        let values: Record<string, unknown>;
        if (ctx.action === "create") {
          values = { ...supplied };
        } else {
          const existing = await store.get(scope, String(recordId));
          values = merge(existing?.values ?? {});
        }
        await assertValid(values);
        enlistment.enlist(store.enlistSetStatement(scope, recordId, values, tx));
        return;
      }
      if (store.inTransaction) {
        // Inside the mutation transaction: a throw here (validation,
        // store failure) rolls the record write back with it.
        const txStore = store.inTransaction(tx);
        let values: Record<string, unknown>;
        if (ctx.action === "create") {
          values = { ...supplied };
        } else {
          const existing = await txStore.get(scope, String(recordId));
          values = merge(existing?.values ?? {});
        }
        await assertValid(values, true);
        await txStore.set(scope, String(recordId), values);
        return;
      }
      if (enlistment?.defer) {
        // Memory/custom store cannot join the transaction/batch:
        // persist only after the record write commits, so a failed
        // write leaves no orphan values row. (Atomicity requires a
        // tx/enlist-capable store — the Drizzle store is both.)
        enlistment.defer(async () => {
          if (ctx.action === "create") {
            await service.setValues(scope, ctx.resource, String(recordId), supplied);
          } else {
            await service.patchValues(scope, ctx.resource, String(recordId), supplied);
          }
        });
        return;
      }
      // Direct seam call outside the kernel pipeline.
      if (ctx.action === "create") {
        await service.setValues(scope, ctx.resource, String(recordId), supplied);
      } else {
        await service.patchValues(scope, ctx.resource, String(recordId), supplied);
      }
    },

    register(ctx: PluginContext) {
      assertStores(ctx.runtime ?? options.runtime, ctx.state ?? options.state);
      // metadata: true without an explicit value store fails fast at
      // assembly — never a silent no-op or implicit memory table.
      // Reverse direction: a value store for a composed resource
      // that did not opt in must not silently enable metadata for it.
      // (A store for a resource absent from this composition is the
      // routes/service-only mounting and stays allowed.)
      for (const info of Object.values(ctx.resources ?? {})) {
        if (!info.metadata && service.isEnabled(info.name)) {
          throw new Error(
            `A metadata value store is registered for resource "${info.name}", but the ` +
              "resource does not enable metadata: true. metadata: true is authoritative: " +
              `add metadata: true to the "${info.name}" resource config, or remove ` +
              `values.${info.name} from createMetadataPlugin.`
          );
        }
      }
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
