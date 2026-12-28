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
 * routes (fail-closed authorization) and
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
  CustomObjectDefinition,
  MetadataFieldDefinition,
  PluginAuthorizeContext,
  PluginTenancyOptions,
  RuntimeKind,
  RuntimeStateConfig,
} from "@honocube/contracts";
import {
  guardPluginApp,
  pluginAuthorizeActionFor,
  requireTenant,
  scopeForEventTenant,
  singleTenantScope,
  SYSTEM_TENANT_SCOPE,
  isPluginTenantConflictError,
  isMetadataValidationError,
  isCustomObjectQueryError,
  MetadataValidationError,
  assertStoreChoice,
} from "@honocube/contracts";
import type {
  CustomObjectStore,
  CustomRecordStore,
  MetadataDefinitionStore,
  MetadataValueStore,
} from "./store.js";
import {
  isCustomObjectDuplicateError,
  isCustomRecordDuplicateError,
  isMetadataDefinitionDuplicateError,
} from "./store.js";
import {
  createCustomObjectService,
  isCustomObjectInUseError,
  isCustomObjectNotFoundError,
  type CustomObjectService,
} from "./custom-objects.js";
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
  /**
   * Seed definitions at boot (registered into the store). With
   * tenancy enabled a seed without `tenantId` is a shared
   * definition; a seed with `tenantId` seeds that tenant's own
   * definition (trusted code only — routes never accept a target
   * tenant). In single mode a seed `tenantId` throws at
   * construction: tenancy is not enabled, definitions are just
   * definitions.
   */
  seed?: MetadataFieldDefinition[];
  /**
   * Dynamic custom objects — explicit opt-in. Pass both stores to
   * mount `/metadata/objects*` routes (object definitions + records);
   * omit it and no object routes exist (404) and no tables are
   * needed. `seed` objects register at boot like seed definitions:
   * shared unless the object carries a `tenantId` (that tenant's
   * own, trusted code only; single mode rejects it).
   */
  customObjects?: {
    objects: CustomObjectStore;
    records: CustomRecordStore;
    seed?: CustomObjectDefinition[];
  };
  /**
   * Guards the tenant-facing routes: definition reads (the tenant's
   * effective shared + own set), validation, values, and — with
   * tenancy enabled — writes to the caller's OWN tenant definitions
   * (`POST /metadata/definitions`, `PUT/DELETE` on an own
   * definition). A tenant admin authorized here manages only its
   * own tenant's fields; it can never write the shared shape or
   * another tenant's definitions. Per-record values additionally
   * require the composed record's own permission (detail to read,
   * update to write/delete — the same permission as editing the
   * record, fail-closed); this hook alone never grants value access
   * to a composed resource. Default-deny: absent this hook (and
   * without `public: true`) tenant-facing routes answer 403. In
   * single mode this is the only gate — definitions are just
   * definitions, there is no shared/own split. Hooks are predicates:
   * definition writes may evaluate a hook twice (route guard, then
   * the handler's exact split check), so keep them side-effect free.
   */
  authorize?: (c: any, appContext: any, context: PluginAuthorizeContext) => boolean | Promise<boolean>;
  /**
   * Guards SHARED definition/object writes only, and only when
   * tenancy is enabled: `POST /metadata/definitions?shared=1`,
   * `PUT/DELETE /metadata/definitions/:id` on a shared definition,
   * `GET /metadata/definitions?shared=1` (the shared set), and the
   * same shapes under `/metadata/objects` for shared custom
   * objects (record routes are never operator-granted).
   * Operator-level and default-deny: when this hook is absent,
   * shared writes answer 403 no matter what `authorize` or `public`
   * say — a tenant admin cannot redefine fields for other tenants.
   * The operator needs no resolved tenant for shared writes and
   * need not also pass `authorize`; conversely the operator hook
   * alone never grants own-tenant definition/object writes, values, or records.
   * Passing it in single mode throws at construction (there is no
   * shared shape there — use `authorize`). Seed shared definitions
   * in code or use the service directly if they are never managed
   * over HTTP.
   */
  authorizeDefinitions?: (c: any, appContext: any, context: PluginAuthorizeContext) => boolean | Promise<boolean>;
  /**
   * Tenancy shape; default multi. `{ mode: "single" }` is the
   * non-tenant deployment: no tenant resolution, no shared/own
   * definition split, one `authorize` gate. Multi: definitions are
   * shared + per-tenant overlay, values tenant-scoped, unresolved
   * tenant answers 403 on tenant-facing routes.
   */
  tenancy?: PluginTenancyOptions;
  /**
   * Explicitly serve the tenant-facing routes without
   * authorization. Default: false (fail-closed). With tenancy
   * enabled this also opens own-tenant definition writes to any
   * resolved tenant; it never opens shared definition writes
   * (those still need `authorizeDefinitions`). In single mode it
   * opens definition writes too — there is no split to protect.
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
  const single = options?.tenancy?.mode === "single";
  if (single && options.authorizeDefinitions !== undefined) {
    throw new Error(
      "createMetadataPlugin: authorizeDefinitions only guards shared " +
        "definitions when tenancy is enabled. In single mode definitions " +
        "are just definitions — gate their writes with authorize (or " +
        "public) and remove authorizeDefinitions."
    );
  }
  // Service construction enforces the explicit-store contract loudly.
  const service: MetadataService = createMetadataService({
    definitions: options?.definitions,
    values: options?.values,
    tenancy: options?.tenancy,
  });
  // Custom objects: explicit opt-in only — absent stores, no
  // service, no routes, no tables. Construction enforces both
  // stores loudly when the option is present at all.
  const customService: CustomObjectService | undefined = options.customObjects
    ? createCustomObjectService({
        objects: options.customObjects.objects,
        records: options.customObjects.records,
        tenancy: options?.tenancy,
      })
    : undefined;
  const seedObjects = options.customObjects?.seed ?? [];
  if (single) {
    for (const object of seedObjects) {
      if (object.tenantId) {
        throw new Error(
          `Seed custom object "${object.id}" carries tenantId ` +
            `"${object.tenantId}", but tenancy is not enabled (single mode) — ` +
            "objects are just objects there. Remove tenantId, or enable tenancy."
        );
      }
    }
  }
  // Seeding is sequential (parallel writes contend on
  // single-connection/single-writer drivers) and retries once on a
  // duplicate/unique clash: two app instances seeding the same id
  // race check-then-insert, and the retry sees the winner's row and
  // overwrites it (seed semantics) instead of failing boot.
  const seedOne = async (create: () => unknown): Promise<void> => {
    try {
      await create();
    } catch (err: any) {
      if (!/duplicate|unique/i.test(String(err?.message ?? err))) throw err;
      await create();
    }
  };
  const seedAll = async (creates: Array<() => unknown>): Promise<void> => {
    for (const create of creates) await seedOne(create);
  };
  const seededObjects: Promise<void> = customService
    ? seedAll(
        seedObjects.map((object) => () =>
          options.customObjects!.objects.create(
            single ? singleTenantScope(options.tenancy) : SYSTEM_TENANT_SCOPE,
            object
          )
        )
      )
    : Promise.resolve();
  seededObjects.catch(() => {});

  // Seed: shared unless the definition carries a tenantId (that
  // tenant's own — trusted code only). Single mode has no tenants:
  // a seed tenantId is a developer error, loudly, at construction.
  const seed = options.seed ?? [];
  if (single) {
    for (const def of seed) {
      if (def.tenantId) {
        throw new Error(
          `Seed metadata definition "${def.id}" carries tenantId ` +
            `"${def.tenantId}", but tenancy is not enabled (single mode) — ` +
            "definitions are just definitions there. Remove tenantId, or " +
            "enable tenancy."
        );
      }
    }
  }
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
  const seeded: Promise<void> = seedAll(
    seed.map((def) => () =>
      options.definitions.create(
        single ? singleTenantScope(options.tenancy) : SYSTEM_TENANT_SCOPE,
        def
      )
    )
  );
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
    if (options.customObjects) {
      assertStoreChoice({
        concern: "metadata.customObjects",
        store: options.customObjects.objects,
        runtime,
        state,
      });
      assertStoreChoice({
        concern: "metadata.customRecords",
        store: options.customObjects.records,
        runtime,
        state,
      });
    }
  };
  if (options.runtime !== undefined || options.state !== undefined) {
    assertStores(options.runtime, options.state);
  }

  // One guard surface (kernel + direct registration share it), two
  // trust levels behind it when tenancy is enabled: shared
  // definition writes are operator-level, own-tenant definition
  // writes and everything else are tenant-facing. The guard cannot
  // know a PUT/DELETE target's owner without a store read, so for
  // definition writes it admits a caller passing either gate and
  // the handler enforces the exact split (shared -> operator only,
  // own -> that tenant + tenant-facing only, other tenant -> 404).
  // Both gates default-deny, so admitting either at the guard never
  // widens access: the handler re-checks the specific gate. In
  // single mode there is no split — the tenant-facing gate is the
  // only gate.
  const isDefinitionWrite = (method: string, path: string): boolean =>
    ["POST", "PUT", "PATCH", "DELETE"].includes(method.toUpperCase()) &&
    /(^|\/)metadata\/definitions(\/|$)/.test(path);
  const isDefinitionsPath = (path: string): boolean =>
    /(^|\/)metadata\/definitions(\/|$)/.test(path);
  // Object-definition writes (create/update/delete the object
  // itself) split exactly like definition writes; record routes
  // (one more path segment) are tenant-facing only.
  const isObjectWrite = (method: string, path: string): boolean =>
    ["POST", "PUT", "PATCH", "DELETE"].includes(method.toUpperCase()) &&
    /(^|\/)metadata\/objects(\/[^/]+)?$/.test(path);
  const isObjectsPath = (path: string): boolean =>
    /(^|\/)metadata\/objects(\/[^/]+)?$/.test(path);
  const isOperatorGuardedWrite = (method: string, path: string): boolean =>
    isDefinitionWrite(method, path) || isObjectWrite(method, path);
  const wantsShared = (c: any): boolean => {
    const value = c?.req?.query?.("shared");
    return value === "1" || value === "true";
  };
  const tenantFacing = async (
    c: any,
    appContext: any,
    context: PluginAuthorizeContext
  ): Promise<boolean> =>
    options.authorize
      ? Boolean(await options.authorize(c, appContext, context))
      : options.public === true;
  const operator = async (
    c: any,
    appContext: any,
    context: PluginAuthorizeContext
  ): Promise<boolean> =>
    options.authorizeDefinitions
      ? Boolean(await options.authorizeDefinitions(c, appContext, context))
      : false;
  const authorization = {
    authorize: async (
      c: any,
      appContext: any,
      context: PluginAuthorizeContext
    ): Promise<boolean> => {
      // Custom objects not opted in: the routes answer 404 (no
      // tables, no data) regardless of the gates.
      if (!customService && /(^|\/)metadata\/objects(\/|$)/.test(context.path)) {
        return true;
      }
      if (single) return tenantFacing(c, appContext, context);
      if (isOperatorGuardedWrite(context.method, context.path)) {
        if (wantsShared(c)) return operator(c, appContext, context);
        return (
          (await operator(c, appContext, context)) ||
          tenantFacing(c, appContext, context)
        );
      }
      if (
        context.method.toUpperCase() === "GET" &&
        (isDefinitionsPath(context.path) || isObjectsPath(context.path)) &&
        wantsShared(c)
      ) {
        return (
          (await operator(c, appContext, context)) ||
          tenantFacing(c, appContext, context)
        );
      }
      return tenantFacing(c, appContext, context);
    },
    // The composite above already folds `public` in for the
    // tenant-facing routes (and never for shared definition
    // writes), so the shared guard must not short-circuit on it.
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
    if (isCustomObjectNotFoundError(error)) {
      return c.json({ error: error.message, code: error.code }, 404);
    }
    if (isCustomObjectQueryError(error)) {
      return c.json({ error: error.message, code: error.code }, 400);
    }
    if (
      isPluginTenantConflictError(error) ||
      isMetadataDefinitionDuplicateError(error) ||
      isCustomObjectDuplicateError(error) ||
      isCustomRecordDuplicateError(error) ||
      isCustomObjectInUseError(error)
    ) {
      return c.json({ error: error.message, code: error.code }, 409);
    }
    throw error;
  };

  return {
    name: "metadata",
    apiVersion: 1,
    // Await at boot to surface seed failures before serving.
    ready: Promise.all([seeded, seededObjects]).then(() => undefined),
    capabilities: { routes: [{ prefix: "/metadata" }], validateWrite: true, writeSink: true },
    permissions: ["metadata:manage", "metadata:definitions:manage", "metadata:objects:manage"],
    authorization,

    async validateWrite(data, ctx) {
      // metadata: true is authoritative: a registered store alone
      // does not enable a resource that did not opt in (assembly
      // refuses that combination for composed resources). Direct
      // seam callers without the flag fall back to store enablement.
      // Non-metadata resources return BEFORE awaiting seeding:
      // awaiting it inside their write transaction deadlocked
      // single-connection drivers (seed writes queue behind the
      // open transaction) — true-gaps v3.
      const enabled = ctx.metadataEnabled ?? service.isEnabled(ctx.resource);
      if (!enabled) return { valid: true };
      await seeded;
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
      // Validation runs against the writing tenant's effective
      // definitions (shared + own overlay). Supplied metadata with
      // an unresolved tenant in multi mode fails closed rather than
      // being stored under another tenant (or globally).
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
        // Unresolved tenant: only the shared required fields can
        // bite — the tenant's own shape is unknowable without it.
        return service.validate(scope ?? SYSTEM_TENANT_SCOPE, ctx.resource, {});
      }
      if (typeof payload.metadata !== "object" || Array.isArray(payload.metadata)) {
        return {
          valid: false,
          errors: { metadata: "metadata must be an object of field values." },
        };
      }
      const result = await service.validate(
        scope!,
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
      const enabled = ctx.metadataEnabled ?? service.isEnabled(ctx.resource);
      if (!enabled) return;
      // validateWrite already awaited seeding in prepare (outside the
      // transaction); only a direct seam call can arrive unsettled.
      // Non-metadata resources return above without awaiting: this
      // sink runs inside their write transaction, where awaiting
      // seed writes deadlocks single-connection drivers.
      if (!seededSettled) await seeded;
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
                tenancy: options.tenancy,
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

      // Definition routes. Single mode: plain definitions behind
      // the one authorize gate, no tenant anywhere. Multi mode:
      // reads serve the caller's effective set (shared + own
      // overlay; `?shared=1` serves the shared set to the
      // operator); writes split by owner — shared writes need the
      // operator hook, own writes need the resolved tenant plus the
      // tenant-facing gate, another tenant's definition is a 404.
      // The tenant always comes from request context, never the
      // body: a body tenantId that disagrees is rejected, never
      // honoured or silently stripped.
      const singleScope = singleTenantScope(options.tenancy);
      const gateContext = (c: any): PluginAuthorizeContext => ({
        action: pluginAuthorizeActionFor(c.req.method ?? "GET", c.req.path ?? "", "metadata"),
        pluginName: "metadata",
        method: c.req.method ?? "GET",
        path: c.req.path ?? "",
      });
      const isOperator = (c: any) =>
        operator(c, c.get?.("appContext") ?? {}, gateContext(c));
      const isTenantFacing = (c: any) =>
        tenantFacing(c, c.get?.("appContext") ?? {}, gateContext(c));
      const forbidden = (c: any, message: string) =>
        c.json({ error: message }, 403);
      const tenantIdRejected = (c: any, message: string) =>
        c.json(
          { error: message, code: "METADATA_VALIDATION", errors: { tenantId: message } },
          422
        );

      api.get("/metadata/definitions", async (c: any) => {
        await seeded;
        const resource = c.req.query("resource") || undefined;
        if (single) {
          const items = await service.listDefinitions(singleScope, resource);
          return c.json({ data: items, total: items.length });
        }
        if (wantsShared(c)) {
          if (!(await isOperator(c))) {
            return forbidden(c, "Unauthorized to manage shared metadata definitions.");
          }
          const items = await service.listDefinitions(SYSTEM_TENANT_SCOPE, resource);
          return c.json({ data: items, total: items.length });
        }
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const items = await service.listDefinitions(tenant.scope, resource);
        return c.json({ data: items, total: items.length });
      });

      api.post("/metadata/definitions", async (c: any) => {
        await seeded;
        const body = (await c.req.json()) ?? {};
        try {
          if (single) {
            if (body.tenantId !== undefined) {
              return tenantIdRejected(
                c,
                "tenantId is not accepted when tenancy is not enabled (single mode)."
              );
            }
            if (body.id && (await service.getDefinition(singleScope, body.id))) {
              return c.json({ error: "Metadata definition id already exists", code: "TENANT_ID_CONFLICT" }, 409);
            }
            const created = await service.defineField(singleScope, body);
            return c.json({ data: created }, 201);
          }
          if (wantsShared(c)) {
            if (!(await isOperator(c))) {
              return forbidden(c, "Unauthorized to manage shared metadata definitions.");
            }
            if (body.tenantId) {
              return tenantIdRejected(
                c,
                "A shared definition carries no tenantId; seed a tenant's own definition in code instead."
              );
            }
            if (body.id && (await service.getDefinition(SYSTEM_TENANT_SCOPE, body.id))) {
              return c.json({ error: "Metadata definition id already exists", code: "TENANT_ID_CONFLICT" }, 409);
            }
            const { tenantId: _sharedTenant, ...rest } = body;
            const created = await service.defineField(SYSTEM_TENANT_SCOPE, rest);
            return c.json({ data: created }, 201);
          }
          const tenant = requireTenant(c, options.tenancy);
          if (!tenant.ok) return tenant.response;
          if (!(await isTenantFacing(c))) {
            return forbidden(c, "Unauthorized to manage metadata.");
          }
          if (body.tenantId && body.tenantId !== tenant.tenantId) {
            return forbidden(
              c,
              "A definition can only be created for your own tenant; the tenant comes from request context, never the body."
            );
          }
          if (body.id && (await service.getDefinition(SYSTEM_TENANT_SCOPE, body.id))) {
            return c.json({ error: "Metadata definition id already exists", code: "TENANT_ID_CONFLICT" }, 409);
          }
          const created = await service.defineField(tenant.scope, body);
          return c.json({ data: created }, 201);
        } catch (error: any) {
          return errorResponse(c, error);
        }
      });

      api.get("/metadata/definitions/:id", async (c: any) => {
        await seeded;
        if (single) {
          const item = await service.getDefinition(singleScope, c.req.param("id"));
          if (!item) return c.json({ error: "Metadata definition not found" }, 404);
          return c.json({ data: item });
        }
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const item = await service.getDefinition(tenant.scope, c.req.param("id"));
        if (!item) return c.json({ error: "Metadata definition not found" }, 404);
        return c.json({ data: item });
      });

      // Shared write target resolution for PUT/DELETE: returns the
      // scope to write under, or a denial Response. Multi only.
      const definitionWriteScope = async (
        c: any,
        id: string,
        bodyTenantId?: unknown
      ): Promise<{ scope: any } | { response: Response }> => {
        const existing = await service.getDefinition(SYSTEM_TENANT_SCOPE, id);
        if (!existing) {
          return { response: c.json({ error: "Metadata definition not found" }, 404) };
        }
        if (!existing.tenantId) {
          if (!(await isOperator(c))) {
            return {
              response: forbidden(
                c,
                "Unauthorized to manage shared metadata definitions."
              ),
            };
          }
          if (bodyTenantId) {
            return {
              response: tenantIdRejected(
                c,
                "A shared definition carries no tenantId; seed a tenant's own definition in code instead."
              ),
            };
          }
          return { scope: SYSTEM_TENANT_SCOPE };
        }
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return { response: tenant.response };
        if (tenant.tenantId !== existing.tenantId) {
          // Another tenant's definition: existence is not confirmed.
          return { response: c.json({ error: "Metadata definition not found" }, 404) };
        }
        if (!(await isTenantFacing(c))) {
          return { response: forbidden(c, "Unauthorized to manage metadata.") };
        }
        if (bodyTenantId && bodyTenantId !== tenant.tenantId) {
          return {
            response: forbidden(
              c,
              "A definition cannot be moved to another tenant."
            ),
          };
        }
        return { scope: tenant.scope };
      };

      api.put("/metadata/definitions/:id", async (c: any) => {
        await seeded;
        const body = (await c.req.json()) ?? {};
        try {
          if (single) {
            if (body.tenantId !== undefined) {
              return tenantIdRejected(
                c,
                "tenantId is not accepted when tenancy is not enabled (single mode)."
              );
            }
            const updated = await service.updateDefinition(
              singleScope,
              c.req.param("id"),
              body
            );
            if (!updated) return c.json({ error: "Metadata definition not found" }, 404);
            return c.json({ data: updated });
          }
          const target = await definitionWriteScope(c, c.req.param("id"), body.tenantId);
          if ("response" in target) return target.response;
          const updated = await service.updateDefinition(
            target.scope,
            c.req.param("id"),
            body
          );
          if (!updated) return c.json({ error: "Metadata definition not found" }, 404);
          return c.json({ data: updated });
        } catch (error: any) {
          return errorResponse(c, error);
        }
      });

      api.delete("/metadata/definitions/:id", async (c: any) => {
        await seeded;
        try {
          if (single) {
            const removed = await service.deleteDefinition(
              singleScope,
              c.req.param("id")
            );
            if (!removed) return c.json({ error: "Metadata definition not found" }, 404);
            return c.json({ success: removed });
          }
          const target = await definitionWriteScope(c, c.req.param("id"));
          if ("response" in target) return target.response;
          const removed = await service.deleteDefinition(
            target.scope,
            c.req.param("id")
          );
          if (!removed) return c.json({ error: "Metadata definition not found" }, 404);
          return c.json({ success: removed });
        } catch (error: any) {
          return errorResponse(c, error);
        }
      });

      api.post("/metadata/validate", async (c: any) => {
        await seeded;
        const body = await c.req.json();
        try {
          if (single) {
            return c.json(
              await service.validate(singleScope, body.resource, body.values ?? {})
            );
          }
          const tenant = requireTenant(c, options.tenancy);
          if (!tenant.ok) return tenant.response;
          return c.json(
            await service.validate(tenant.scope, body.resource, body.values ?? {})
          );
        } catch (error: any) {
          return errorResponse(c, error);
        }
      });

      // Custom-object routes (explicit opt-in). Same tenancy shape
      // as definitions: single mode plain objects behind the one
      // authorize gate; multi mode reads serve the effective set
      // (shared + own overlay; `?shared=1` the shared set to the
      // operator), object-definition writes split by owner (shared
      // -> operator hook, own -> resolved tenant + tenant-facing
      // gate, another tenant's -> 404), and records are always
      // tenant-facing and tenant-owned — a shared object never
      // means shared records, and the operator hook alone never
      // grants record access. Absent the opt-in, the whole
      // /metadata/objects* namespace is a plain 404.
      if (!customService) {
        const notEnabled = (c: any) =>
          c.json(
            {
              error:
                "Custom objects are not enabled: pass customObjects: { objects, records } stores to createMetadataPlugin.",
              code: "CUSTOM_OBJECTS_NOT_ENABLED",
            },
            404
          );
        api.all("/metadata/objects", notEnabled);
        api.all("/metadata/objects/*", notEnabled);
      } else {
        const objects = customService;

        // Owner-exact write target for PATCH/DELETE object, mirroring
        // definitionWriteScope. Multi only; single writes plain.
        const objectWriteScope = async (
          c: any,
          name: string,
          bodyTenantId?: unknown
        ): Promise<{ scope: any } | { response: Response }> => {
          const raw = await options.customObjects!.objects.list(
            SYSTEM_TENANT_SCOPE
          );
          const candidates = raw.filter((o) => o.name === name);
          if (candidates.length === 0) {
            return {
              response: c.json(
                { error: "Custom object not found", code: "CUSTOM_OBJECT_NOT_FOUND" },
                404
              ),
            };
          }
          const sharedObject = candidates.find((o) => !o.tenantId);
          if (wantsShared(c)) {
            if (!sharedObject) {
              return {
                response: c.json(
                  { error: "Custom object not found", code: "CUSTOM_OBJECT_NOT_FOUND" },
                  404
                ),
              };
            }
            if (!(await isOperator(c))) {
              return {
                response: forbidden(c, "Unauthorized to manage shared custom objects."),
              };
            }
            if (bodyTenantId) {
              return {
                response: tenantIdRejected(
                  c,
                  "A shared object carries no tenantId; seed a tenant's own object in code instead."
                ),
              };
            }
            return { scope: SYSTEM_TENANT_SCOPE };
          }
          // The caller's own object wins when a tenant is resolved;
          // otherwise the shared object is the operator's target.
          const tenant = requireTenant(c, options.tenancy);
          const ownObject = tenant.ok
            ? candidates.find((o) => o.tenantId === tenant.tenantId)
            : undefined;
          if (ownObject) {
            if (!(await isTenantFacing(c))) {
              return { response: forbidden(c, "Unauthorized to manage metadata.") };
            }
            if (bodyTenantId && tenant.ok && bodyTenantId !== tenant.tenantId) {
              return {
                response: forbidden(c, "An object cannot be moved to another tenant."),
              };
            }
            return { scope: (tenant as any).scope };
          }
          if (sharedObject) {
            if (!(await isOperator(c))) {
              return {
                response: forbidden(
                  c,
                  "Unauthorized to manage shared custom objects."
                ),
              };
            }
            if (bodyTenantId) {
              return {
                response: tenantIdRejected(
                  c,
                  "A shared object carries no tenantId; seed a tenant's own object in code instead."
                ),
              };
            }
            return { scope: SYSTEM_TENANT_SCOPE };
          }
          // Only another tenant's object exists: existence unconfirmed.
          if (!tenant.ok) return { response: tenant.response };
          return {
            response: c.json(
              { error: "Custom object not found", code: "CUSTOM_OBJECT_NOT_FOUND" },
              404
            ),
          };
        };

        api.get("/metadata/objects", async (c: any) => {
          await seededObjects;
          if (single) {
            const items = await objects.listObjects(singleScope);
            return c.json({ data: items, total: items.length });
          }
          if (wantsShared(c)) {
            if (!(await isOperator(c))) {
              return forbidden(c, "Unauthorized to manage shared custom objects.");
            }
            const items = await objects.listObjects(SYSTEM_TENANT_SCOPE);
            return c.json({ data: items, total: items.length });
          }
          const tenant = requireTenant(c, options.tenancy);
          if (!tenant.ok) return tenant.response;
          const items = await objects.listObjects(tenant.scope);
          return c.json({ data: items, total: items.length });
        });

        api.post("/metadata/objects", async (c: any) => {
          await seededObjects;
          const body = (await c.req.json()) ?? {};
          try {
            if (single) {
              if (body.tenantId !== undefined) {
                return tenantIdRejected(
                  c,
                  "tenantId is not accepted when tenancy is not enabled (single mode)."
                );
              }
              if (
                body.id &&
                (await options.customObjects!.objects.get(singleScope, body.id))
              ) {
                return c.json(
                  { error: "Custom object id already exists", code: "TENANT_ID_CONFLICT" },
                  409
                );
              }
              const created = await objects.createObject(singleScope, body);
              return c.json({ data: created }, 201);
            }
            if (wantsShared(c)) {
              if (!(await isOperator(c))) {
                return forbidden(c, "Unauthorized to manage shared custom objects.");
              }
              if (body.tenantId) {
                return tenantIdRejected(
                  c,
                  "A shared object carries no tenantId; seed a tenant's own object in code instead."
                );
              }
              if (
                body.id &&
                (await options.customObjects!.objects.get(SYSTEM_TENANT_SCOPE, body.id))
              ) {
                return c.json(
                  { error: "Custom object id already exists", code: "TENANT_ID_CONFLICT" },
                  409
                );
              }
              const { tenantId: _sharedTenant, ...rest } = body;
              const created = await objects.createObject(SYSTEM_TENANT_SCOPE, rest);
              return c.json({ data: created }, 201);
            }
            const tenant = requireTenant(c, options.tenancy);
            if (!tenant.ok) return tenant.response;
            if (!(await isTenantFacing(c))) {
              return forbidden(c, "Unauthorized to manage metadata.");
            }
            if (body.tenantId && body.tenantId !== tenant.tenantId) {
              return forbidden(
                c,
                "An object can only be created for your own tenant; the tenant comes from request context, never the body."
              );
            }
            if (
              body.id &&
              (await options.customObjects!.objects.get(SYSTEM_TENANT_SCOPE, body.id))
            ) {
              return c.json(
                { error: "Custom object id already exists", code: "TENANT_ID_CONFLICT" },
                409
              );
            }
            const created = await objects.createObject(tenant.scope, body);
            return c.json({ data: created }, 201);
          } catch (error: any) {
            return errorResponse(c, error);
          }
        });

        api.get("/metadata/objects/:name", async (c: any) => {
          await seededObjects;
          const name = c.req.param("name");
          if (single) {
            const item = await objects.getObject(singleScope, name);
            if (!item) {
              return c.json(
                { error: "Custom object not found", code: "CUSTOM_OBJECT_NOT_FOUND" },
                404
              );
            }
            return c.json({ data: item });
          }
          if (wantsShared(c)) {
            if (!(await isOperator(c))) {
              return forbidden(c, "Unauthorized to manage shared custom objects.");
            }
            const item = await objects.getObject(SYSTEM_TENANT_SCOPE, name);
            if (!item) {
              return c.json(
                { error: "Custom object not found", code: "CUSTOM_OBJECT_NOT_FOUND" },
                404
              );
            }
            return c.json({ data: item });
          }
          const tenant = requireTenant(c, options.tenancy);
          if (!tenant.ok) return tenant.response;
          const item = await objects.getObject(tenant.scope, name);
          if (!item) {
            return c.json(
              { error: "Custom object not found", code: "CUSTOM_OBJECT_NOT_FOUND" },
              404
            );
          }
          return c.json({ data: item });
        });

        const updateObjectRoute = async (c: any) => {
          await seededObjects;
          const body = (await c.req.json()) ?? {};
          try {
            if (single) {
              if (body.tenantId !== undefined) {
                return tenantIdRejected(
                  c,
                  "tenantId is not accepted when tenancy is not enabled (single mode)."
                );
              }
              const updated = await objects.updateObject(
                singleScope,
                c.req.param("name"),
                body
              );
              if (!updated) {
                return c.json(
                  { error: "Custom object not found", code: "CUSTOM_OBJECT_NOT_FOUND" },
                  404
                );
              }
              return c.json({ data: updated });
            }
            const target = await objectWriteScope(
              c,
              c.req.param("name"),
              body.tenantId
            );
            if ("response" in target) return target.response;
            const updated = await objects.updateObject(
              target.scope,
              c.req.param("name"),
              body
            );
            if (!updated) {
              return c.json(
                { error: "Custom object not found", code: "CUSTOM_OBJECT_NOT_FOUND" },
                404
              );
            }
            return c.json({ data: updated });
          } catch (error: any) {
            return errorResponse(c, error);
          }
        };
        api.patch("/metadata/objects/:name", updateObjectRoute);
        api.put("/metadata/objects/:name", updateObjectRoute);

        api.delete("/metadata/objects/:name", async (c: any) => {
          await seededObjects;
          try {
            if (single) {
              const removed = await objects.deleteObject(
                singleScope,
                c.req.param("name")
              );
              if (!removed) {
                return c.json(
                  { error: "Custom object not found", code: "CUSTOM_OBJECT_NOT_FOUND" },
                  404
                );
              }
              return c.json({ success: removed });
            }
            const target = await objectWriteScope(c, c.req.param("name"));
            if ("response" in target) return target.response;
            const removed = await objects.deleteObject(
              target.scope,
              c.req.param("name")
            );
            if (!removed) {
              return c.json(
                { error: "Custom object not found", code: "CUSTOM_OBJECT_NOT_FOUND" },
                404
              );
            }
            return c.json({ success: removed });
          } catch (error: any) {
            return errorResponse(c, error);
          }
        });

        // Records. Query: ?filter.<field>=<value> (equality, coerced
        // by field type), ?search=, ?sort=<field|id|createdAt|
        // updatedAt>, ?order=asc|desc, ?limit=, ?offset=. Unknown
        // parameters fail loud (400) — never silently ignored.
        const parseRecordQuery = (c: any) => {
          const raw =
            typeof c.req.queries === "function"
              ? c.req.queries()
              : Object.fromEntries(
                  new URL(c.req.url).searchParams.entries()
                );
          const query: Record<string, any> = { filter: {} };
          for (const [key, value] of Object.entries(raw)) {
            const singleValue = Array.isArray(value) ? value[0] : value;
            if (key.startsWith("filter.")) {
              query.filter[key.slice("filter.".length)] = singleValue;
            } else if (["search", "sort", "order"].includes(key)) {
              query[key] = singleValue;
            } else if (key === "limit" || key === "offset") {
              query[key] = Number(singleValue);
            } else {
              throw Object.assign(
                new Error(
                  `Unknown query parameter "${key}" for custom records. ` +
                    "Supported: filter.<field>, search, sort, order, limit, offset."
                ),
                { code: "CUSTOM_OBJECT_QUERY", status: 400 }
              );
            }
          }
          if (Object.keys(query.filter).length === 0) delete query.filter;
          return query;
        };

        api.get("/metadata/objects/:name/records", async (c: any) => {
          await seededObjects;
          const tenant = requireTenant(c, options.tenancy);
          if (!tenant.ok) return tenant.response;
          try {
            const page = await objects.listRecords(
              tenant.scope,
              c.req.param("name"),
              parseRecordQuery(c)
            );
            return c.json(page);
          } catch (error: any) {
            return errorResponse(c, error);
          }
        });

        api.post("/metadata/objects/:name/records", async (c: any) => {
          await seededObjects;
          const tenant = requireTenant(c, options.tenancy);
          if (!tenant.ok) return tenant.response;
          const body = (await c.req.json()) ?? {};
          try {
            if (body.tenantId !== undefined && !single) {
              if (body.tenantId !== tenant.tenantId) {
                return forbidden(
                  c,
                  "A record can only be created for your own tenant; the tenant comes from request context, never the body."
                );
              }
            }
            if (single && body.tenantId !== undefined) {
              return tenantIdRejected(
                c,
                "tenantId is not accepted when tenancy is not enabled (single mode)."
              );
            }
            const values = body.values ?? body;
            const created = await objects.createRecord(
              tenant.scope,
              c.req.param("name"),
              values,
              body.values ? body.id : undefined
            );
            return c.json({ data: created }, 201);
          } catch (error: any) {
            return errorResponse(c, error);
          }
        });

        api.get("/metadata/objects/:name/records/:id", async (c: any) => {
          await seededObjects;
          const tenant = requireTenant(c, options.tenancy);
          if (!tenant.ok) return tenant.response;
          try {
            const record = await objects.getRecord(
              tenant.scope,
              c.req.param("name"),
              c.req.param("id")
            );
            if (!record) return c.json({ error: "Custom record not found" }, 404);
            return c.json({ data: record });
          } catch (error: any) {
            return errorResponse(c, error);
          }
        });

        const writeRecord = (mode: "replace" | "patch") => async (c: any) => {
          await seededObjects;
          const tenant = requireTenant(c, options.tenancy);
          if (!tenant.ok) return tenant.response;
          const body = (await c.req.json()) ?? {};
          try {
            if (single && body.tenantId !== undefined) {
              return tenantIdRejected(
                c,
                "tenantId is not accepted when tenancy is not enabled (single mode)."
              );
            }
            if (!single && body.tenantId !== undefined && body.tenantId !== tenant.tenantId) {
              return forbidden(c, "A record cannot be moved to another tenant.");
            }
            const values = body.values ?? body;
            const record =
              mode === "replace"
                ? await objects.replaceRecord(
                    tenant.scope,
                    c.req.param("name"),
                    c.req.param("id"),
                    values
                  )
                : await objects.patchRecord(
                    tenant.scope,
                    c.req.param("name"),
                    c.req.param("id"),
                    values
                  );
            if (!record) return c.json({ error: "Custom record not found" }, 404);
            return c.json({ data: record });
          } catch (error: any) {
            return errorResponse(c, error);
          }
        };
        api.put("/metadata/objects/:name/records/:id", writeRecord("replace"));
        api.patch("/metadata/objects/:name/records/:id", writeRecord("patch"));

        api.delete("/metadata/objects/:name/records/:id", async (c: any) => {
          await seededObjects;
          const tenant = requireTenant(c, options.tenancy);
          if (!tenant.ok) return tenant.response;
          try {
            const removed = await objects.deleteRecord(
              tenant.scope,
              c.req.param("name"),
              c.req.param("id")
            );
            if (!removed) return c.json({ error: "Custom record not found" }, 404);
            return c.json({ success: removed });
          } catch (error: any) {
            return errorResponse(c, error);
          }
        });
      }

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
