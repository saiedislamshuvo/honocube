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
  /**
   * Guards the tenant-facing routes: definition reads and validation.
   * Per-record values additionally require the composed record's own
   * permission (detail to read, update to write/delete — the same
   * permission as editing the record, fail-closed); this hook alone
   * never grants value access to a composed resource. It does NOT
   * grant definition writes —
   * definitions are shared by every tenant, so redefining them is
   * operator-level (see `authorizeDefinitions`). A tenant admin
   * authorized here cannot redefine fields for other tenants.
   */
  authorize?: (c: any, appContext: any, context: PluginAuthorizeContext) => boolean | Promise<boolean>;
  /**
   * Guards definition writes only (`POST/PUT/DELETE
   * /metadata/definitions*`): creating, updating, or deleting the
   * shared shape every tenant validates against. Operator-only by
   * design and default-deny: when this hook is absent, definition
   * writes answer 403 no matter what `authorize` or `public` say.
   * When present it is the only gate on those routes (no tenant
   * need resolve — definitions carry no tenant), and it need not
   * also pass `authorize`. Seed definitions in code or use the
   * service directly if definitions are never managed over HTTP.
   */
  authorizeDefinitions?: (c: any, appContext: any, context: PluginAuthorizeContext) => boolean | Promise<boolean>;
  /** Value tenant isolation; default multi, `{mode:"single"}` opts out. Definitions are shared either way. */
  tenancy?: PluginTenancyOptions;
  /**
   * Explicitly serve the tenant-facing routes without
   * authorization. Default: false (fail-closed). Never opens
   * definition writes; those still need `authorizeDefinitions`.
   */
  public?: boolean;
  /** Declared deployment shape (P0.6); app-level runtime via PluginContext takes precedence. */
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
}

export function createMetadataPlugin(options: MetadataPluginOptions): Plugin {
  for (const key of ["authorize", "authorizeDefinitions"] as const) {
    if (options?.[key] !== undefined && typeof options[key] !== "function") {
      throw new Error(
        `createMetadataPlugin: ${key} must be a function ` +
          `(c, appContext, context) => boolean; got ${typeof options[key]}.`
      );
    }
  }
  // Service construction enforces the explicit-store contract loudly.
  const service: MetadataService = createMetadataService({
    definitions: options?.definitions,
    values: options?.values,
  });
  // Definitions are shared across tenants: seed needs no tenantId
  // (a legacy tenantId on a seed definition is ignored).
  const seed = (options.seed ?? []).map((def) => {
    const { tenantId: _legacyTenant, ...rest } = def as any;
    return rest;
  });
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
  // of the same id); awaited before validation and routes so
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

  // One guard surface (kernel + direct registration share it), two
  // trust levels behind it: definition writes are operator-level
  // and default-deny, everything else is tenant-facing. The split
  // lives here, not in a comment telling developers to sniff paths
  // in their own hook — the unsafe wiring (one tenant-admin hook
  // covering shared definitions) is no longer the easy wiring.
  const isDefinitionWrite = (method: string, path: string): boolean =>
    ["POST", "PUT", "PATCH", "DELETE"].includes(method.toUpperCase()) &&
    /(^|\/)metadata\/definitions(\/|$)/.test(path);
  const authorization = {
    authorize: async (
      c: any,
      appContext: any,
      context: PluginAuthorizeContext
    ): Promise<boolean> => {
      if (isDefinitionWrite(context.method, context.path)) {
        return options.authorizeDefinitions
          ? Boolean(await options.authorizeDefinitions(c, appContext, context))
          : false;
      }
      if (options.authorize) {
        return Boolean(await options.authorize(c, appContext, context));
      }
      return options.public === true;
    },
    // The composite above already folds `public` in for the
    // tenant-facing routes (and never for definition writes), so
    // the shared guard must not short-circuit on it.
    public: false,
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
    permissions: ["metadata:manage", "metadata:definitions:manage"],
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
      // Definitions are shared (same for all tenants), so validation
      // needs no tenant. Values are tenant-scoped: supplied metadata
      // with an unresolved tenant in multi mode fails closed rather
      // than being stored under another tenant (or globally).
      const scope = scopeForEventTenant(ctx.tenantId, options.tenancy);
      if (!scope && hasMetadata) {
        return {
          valid: false,
          errors: {
            _tenant:
              "tenant must be resolved to store metadata values; refusing to store them under another tenant.",
          },
        };
      }
      if (!hasMetadata) {
        // Required fields bite on create even without a metadata
        // object; partial updates without metadata are untouched.
        if (ctx.action !== "create") return { valid: true };
        return service.validate(ctx.resource, {});
      }
      if (typeof payload.metadata !== "object" || Array.isArray(payload.metadata)) {
        return {
          valid: false,
          errors: { metadata: "metadata must be an object of field values." },
        };
      }
      const result = await service.validate(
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
        const result = await svc.validate(ctx.resource, values);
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

      // Per-record authorization: values belong to a record, so the
      // record's own policy decides — detail to read values, update
      // to write/delete them (same permission as editing the
      // record). Composed resources carry the kernel seam; a value
      // store for a resource absent from this composition is the
      // routes/service-only mounting, where `authorize`/`public`
      // above remains the only gate. A composed resource without
      // the seam fails closed rather than skipping the check.
      const composed = new Map(
        Object.values(ctx.resources ?? {}).map((info) => [info.name, info])
      );
      const authorizeRecord = async (
        c: any,
        resource: string,
        action: "detail" | "update",
        recordId: string
      ): Promise<Response | null> => {
        const info = composed.get(resource);
        if (!info) return null;
        if (!info.authorizeRecord) {
          return c.json(
            { error: "Unauthorized to manage metadata for this record." },
            403
          );
        }
        const appContext = c.get?.("appContext") ?? {};
        const result = await info.authorizeRecord(c, appContext, action, recordId);
        if (result.allowed) return null;
        return result.status === 404
          ? c.json({ error: "Record not found" }, 404)
          : c.json(
              { error: "Unauthorized to manage metadata for this record." },
              403
            );
      };

      // Tenant-facing routes: requireTenant first (403 unresolved).
      // Values are tenant-scoped (another tenant's row is
      // invisible); definition reads serve the shared shape to
      // every resolved tenant. Definition writes are the exception:
      // operator-level, gated only by `authorizeDefinitions`
      // (default-deny in the composite guard above), with no tenant
      // to resolve — definitions carry none.

      api.get("/metadata/definitions", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const items = await service.listDefinitions(
          c.req.query("resource") || undefined
        );
        return c.json({ data: items, total: items.length });
      });

      api.post("/metadata/definitions", async (c: any) => {
        await seeded;
        const body = await c.req.json();
        const { tenantId: _bodyTenant, ...rest } = body ?? {};
        if (rest.id && (await service.getDefinition(rest.id))) {
          return c.json({ error: "Metadata definition id already exists", code: "TENANT_ID_CONFLICT" }, 409);
        }
        try {
          const created = await service.defineField(rest);
          return c.json({ data: created }, 201);
        } catch (error: any) {
          return errorResponse(c, error);
        }
      });

      api.get("/metadata/definitions/:id", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const item = await service.getDefinition(c.req.param("id"));
        if (!item) return c.json({ error: "Metadata definition not found" }, 404);
        return c.json({ data: item });
      });

      api.put("/metadata/definitions/:id", async (c: any) => {
        await seeded;
        const body = await c.req.json();
        const { tenantId: _bodyTenant, ...rest } = body ?? {};
        try {
          const updated = await service.updateDefinition(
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
        const removed = await service.deleteDefinition(c.req.param("id"));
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
            await service.validate(body.resource, body.values ?? {})
          );
        } catch (error: any) {
          return errorResponse(c, error);
        }
      });

      // Bulk values for list pages: GET /metadata/:resource?recordIds=1,2
      // (bounded; one request per page, never one per row).
      api.get("/metadata/:resource", async (c: any) => {
        await seeded;
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const raw = c.req.query("recordIds") ?? "";
        const recordIds = raw.split(",").map((v: string) => v.trim()).filter(Boolean);
        if (recordIds.length === 0) {
          return c.json(
            { error: "recordIds query parameter is required", code: "METADATA_RECORD_IDS_REQUIRED" },
            400
          );
        }
        if (recordIds.length > 100) {
          return c.json(
            { error: "recordIds is limited to 100 records per request", code: "METADATA_RECORD_IDS_TOO_MANY" },
            400
          );
        }
        for (const recordId of recordIds) {
          const denied = await authorizeRecord(
            c,
            c.req.param("resource"),
            "detail",
            recordId
          );
          if (denied) return denied;
        }
        try {
          const values = await service.getValuesMany(
            tenant.scope,
            c.req.param("resource"),
            recordIds
          );
          return c.json({ data: values, total: Object.keys(values).length });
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
        const denied = await authorizeRecord(
          c,
          c.req.param("resource"),
          "detail",
          c.req.param("recordId")
        );
        if (denied) return denied;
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
        const denied = await authorizeRecord(
          c,
          c.req.param("resource"),
          "update",
          c.req.param("recordId")
        );
        if (denied) return denied;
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
        const denied = await authorizeRecord(
          c,
          c.req.param("resource"),
          "update",
          c.req.param("recordId")
        );
        if (denied) return denied;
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
