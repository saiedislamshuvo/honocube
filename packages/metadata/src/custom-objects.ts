/**
 * createCustomObjectService — dynamic custom objects: runtime-defined
 * objects plus validated records, the second half of
 * `@honocube/metadata` (separate service, same plugin mounts both —
 * clearer opt-in: no stores passed, no tables, no routes).
 *
 * Tenancy is opt-in (`tenancy: { mode: "single" }` for non-tenant
 * deployments — the same option the metadata service/plugin take;
 * multi is the default):
 *
 * - Single mode: objects are just objects. Calls take no scope at
 *   all — `createObject(def)`, `listRecords(name, query)` — and no
 *   tenant concept appears.
 * - Multi mode: every call takes an explicit
 *   {@link PluginTenantScope}. A tenant scope reads its effective
 *   objects (shared + own overlay; its own shadows the shared object
 *   with the same name) and writes its own objects and records;
 *   {@link SYSTEM_TENANT_SCOPE} is the operator scope for the shared
 *   set (and cross-tenant record maintenance). Records are always
 *   the writing tenant's own — a shared object never means shared
 *   records. A scope-less call in multi mode throws loudly.
 *
 * Object delete is blocked while records exist (409, with the
 * count) — delete the records first; there is no cascade and no
 * soft-delete. Object `name` is immutable; fields may evolve: old
 * records read with defaults for added fields, writes validate
 * against the current shape, and a patch prunes keys whose field
 * was removed.
 */

import type {
  CustomObjectDefinition,
  CustomRecord,
  CustomRecordPage,
  CustomRecordQuery,
  MetadataValues,
  PluginTenancyOptions,
  PluginTenantScope,
} from "@honocube/contracts";
import {
  MetadataValidationError,
  PluginTenantConflictError,
  applyCustomRecordQuery,
  effectiveCustomObjects,
  effectiveMetadataValues,
  singleTenantScope,
  validateCustomObjectDefinition,
  validateCustomRecordValues,
} from "@honocube/contracts";
import type { CustomObjectStore, CustomRecordStore } from "./store.js";
import { customObjectTenantId, definitionWritableBy } from "./store.js";

export interface CustomObjectServiceOptions {
  /**
   * Object-definition persistence — required, explicit (no implicit
   * memory default). Drizzle store from `@honocube/metadata/drizzle`,
   * your own port implementation, or
   * `createMemoryCustomObjectStore()` as an explicit dev/test choice.
   */
  objects: CustomObjectStore;
  /** Record persistence — required, explicit, same rule as `objects`. */
  records: CustomRecordStore;
  /**
   * Tenancy shape, same option as the plugin. Default multi: calls
   * take an explicit scope. `{ mode: "single" }`: non-tenant
   * deployment — calls take no scope and objects carry no tenant.
   */
  tenancy?: PluginTenancyOptions;
}

/** No (effective) object with that name is visible to the caller. */
export class CustomObjectNotFoundError extends Error {
  readonly status = 404;
  readonly code = "CUSTOM_OBJECT_NOT_FOUND";
  constructor(name: string) {
    super(`Custom object "${name}" not found.`);
    this.name = "CustomObjectNotFoundError";
  }
}

export function isCustomObjectNotFoundError(
  error: unknown
): error is CustomObjectNotFoundError {
  return (
    error instanceof CustomObjectNotFoundError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "CUSTOM_OBJECT_NOT_FOUND")
  );
}

/** Object delete blocked: records still exist (no cascade, by design). */
export class CustomObjectInUseError extends Error {
  readonly status = 409;
  readonly code = "CUSTOM_OBJECT_IN_USE";
  readonly recordCount: number;
  constructor(name: string, recordCount: number) {
    super(
      `Custom object "${name}" still has ${recordCount} record(s); ` +
        "delete the records first — object delete never cascades."
    );
    this.name = "CustomObjectInUseError";
    this.recordCount = recordCount;
  }
}

export function isCustomObjectInUseError(
  error: unknown
): error is CustomObjectInUseError {
  return (
    error instanceof CustomObjectInUseError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "CUSTOM_OBJECT_IN_USE")
  );
}

export interface CustomObjectService {
  /**
   * Effective objects for `scope`: a tenant's shared + own overlay,
   * the shared set for the operator (system) scope. Single mode:
   * call with no scope.
   */
  listObjects(scope: PluginTenantScope): Promise<CustomObjectDefinition[]>;
  listObjects(): Promise<CustomObjectDefinition[]>;
  /**
   * The effective object by name (own shadows shared), or
   * `undefined` when no object with that name is visible.
   * Single mode: `getObject(name)`.
   */
  getObject(
    scope: PluginTenantScope,
    name: string
  ): Promise<CustomObjectDefinition | undefined>;
  getObject(name: string): Promise<CustomObjectDefinition | undefined>;
  /**
   * Create an object: under a tenant scope it becomes that tenant's
   * own (shadowing a shared object of the same name for that tenant
   * only); under the system scope it is shared unless the object
   * carries a `tenantId` (seeding that tenant's). Single mode:
   * `createObject(object)`.
   */
  createObject(
    scope: PluginTenantScope,
    object: CustomObjectDefinition
  ): Promise<CustomObjectDefinition>;
  createObject(object: CustomObjectDefinition): Promise<CustomObjectDefinition>;
  /**
   * Update an object the scope may write (tenant: its own; operator:
   * shared). A name that only exists as shared reads as absent to a
   * tenant — create an own object to shadow it instead. `name` and
   * `tenantId` are immutable. Single: `updateObject(name, patch)`.
   */
  updateObject(
    scope: PluginTenantScope,
    name: string,
    patch: Partial<CustomObjectDefinition>
  ): Promise<CustomObjectDefinition | undefined>;
  updateObject(
    name: string,
    patch: Partial<CustomObjectDefinition>
  ): Promise<CustomObjectDefinition | undefined>;
  /**
   * Delete an object the scope may write. Blocked (throws
   * {@link CustomObjectInUseError}) while records exist — for a
   * shared object, any tenant's records block the operator.
   * Single: `deleteObject(name)`.
   */
  deleteObject(scope: PluginTenantScope, name: string): Promise<boolean>;
  deleteObject(name: string): Promise<boolean>;
  /**
   * Records of the effective object, equality filter + text search
   * + sort + pagination (fail-loud query). Values read with field
   * defaults applied. Single: `listRecords(name, query?)`.
   */
  listRecords(
    scope: PluginTenantScope,
    objectName: string,
    query?: CustomRecordQuery
  ): Promise<CustomRecordPage>;
  listRecords(
    objectName: string,
    query?: CustomRecordQuery
  ): Promise<CustomRecordPage>;
  /** One record of the object visible to `scope`, or `undefined`. */
  getRecord(
    scope: PluginTenantScope,
    objectName: string,
    id: string
  ): Promise<CustomRecord | undefined>;
  getRecord(objectName: string, id: string): Promise<CustomRecord | undefined>;
  /**
   * Create a record validated against the effective object's fields
   * (required, select options, unknown keys rejected). `id` is
   * optional (generated when absent). Single:
   * `createRecord(name, values, id?)`.
   */
  createRecord(
    scope: PluginTenantScope,
    objectName: string,
    values: MetadataValues,
    id?: string
  ): Promise<CustomRecord>;
  createRecord(
    objectName: string,
    values: MetadataValues,
    id?: string
  ): Promise<CustomRecord>;
  /** Replace a record's values (validated as a whole). */
  replaceRecord(
    scope: PluginTenantScope,
    objectName: string,
    id: string,
    values: MetadataValues
  ): Promise<CustomRecord | undefined>;
  replaceRecord(
    objectName: string,
    id: string,
    values: MetadataValues
  ): Promise<CustomRecord | undefined>;
  /**
   * Merge into a record's values; a `null` value removes the key.
   * Keys whose field was removed from the object are pruned.
   */
  patchRecord(
    scope: PluginTenantScope,
    objectName: string,
    id: string,
    patch: MetadataValues
  ): Promise<CustomRecord | undefined>;
  patchRecord(
    objectName: string,
    id: string,
    patch: MetadataValues
  ): Promise<CustomRecord | undefined>;
  /** Delete a record the scope owns; otherwise `false`. */
  deleteRecord(
    scope: PluginTenantScope,
    objectName: string,
    id: string
  ): Promise<boolean>;
  deleteRecord(objectName: string, id: string): Promise<boolean>;
}

const isScope = (value: unknown): value is PluginTenantScope =>
  typeof value === "object" &&
  value !== null &&
  "mode" in value &&
  "tenantId" in value &&
  !("name" in value);

export function createCustomObjectService(
  options: CustomObjectServiceOptions
): CustomObjectService {
  if (!options?.objects) {
    throw new Error(
      "createCustomObjectService: objects store is required — custom " +
        "objects are explicit opt-in and there is no implicit in-memory " +
        "default. Pass the Drizzle store from " +
        '"@honocube/metadata/drizzle", your own port implementation, or ' +
        "createMemoryCustomObjectStore() as an explicit dev/test choice."
    );
  }
  if (!options?.records) {
    throw new Error(
      "createCustomObjectService: records store is required — custom " +
        "objects are explicit opt-in and there is no implicit in-memory " +
        "default. Pass the Drizzle store from " +
        '"@honocube/metadata/drizzle", your own port implementation, or ' +
        "createMemoryCustomRecordStore() as an explicit dev/test choice."
    );
  }
  const objects = options.objects;
  const records = options.records;
  const single = options.tenancy?.mode === "single";

  /** Same scope contract as the metadata service (see service.ts). */
  const resolveScope = (
    scope: PluginTenantScope | undefined,
    method: string
  ): PluginTenantScope => {
    if (scope === undefined) {
      if (single) return singleTenantScope(options.tenancy);
      throw new Error(
        `createCustomObjectService.${method}: a tenant scope is required ` +
          "when tenancy is enabled — pass tenantScope(tenantId) for a " +
          "tenant's objects or SYSTEM_TENANT_SCOPE for the shared set. " +
          'Non-tenant deployments opt out with tenancy: { mode: "single" }.'
      );
    }
    if (scope.mode !== "system") {
      if (single && scope.mode === "multi") {
        throw new Error(
          `createCustomObjectService.${method}: got a tenant scope, but ` +
            'this service is single-tenant (tenancy: { mode: "single" }) ' +
            "— objects carry no tenant there; call without a scope."
        );
      }
      if (!single && scope.mode === "single") {
        throw new Error(
          `createCustomObjectService.${method}: got the single-tenant ` +
            "scope, but tenancy is enabled on this service — pass " +
            "tenantScope(tenantId) or SYSTEM_TENANT_SCOPE."
        );
      }
    }
    return scope;
  };

  /** Raw visible objects split into shared + own for a resolved scope. */
  const splitVisible = async (scope: PluginTenantScope) => {
    const raw = await objects.list(scope);
    const shared = raw.filter((o) => customObjectTenantId(o) === undefined);
    const own =
      scope.mode === "multi"
        ? raw.filter((o) => customObjectTenantId(o) === scope.tenantId)
        : [];
    return { raw, shared, own };
  };

  const effectiveFor = async (
    scope: PluginTenantScope
  ): Promise<CustomObjectDefinition[]> => {
    const { raw, shared, own } = await splitVisible(scope);
    if (scope.mode === "single") return raw;
    if (scope.mode === "system") return shared;
    return effectiveCustomObjects(shared, own);
  };

  const requireObject = async (
    scope: PluginTenantScope,
    name: string
  ): Promise<CustomObjectDefinition> => {
    const object = (await effectiveFor(scope)).find((o) => o.name === name);
    if (!object) throw new CustomObjectNotFoundError(name);
    return object;
  };

  /** The row `scope` may write for `name`, if any (owner-exact). */
  const writableObject = async (
    scope: PluginTenantScope,
    name: string
  ): Promise<CustomObjectDefinition | undefined> => {
    const { raw } = await splitVisible(scope);
    return raw.find(
      (o) => o.name === name && definitionWritableBy(scope, o)
    );
  };

  const assertValidObject = (object: Partial<CustomObjectDefinition>) => {
    const result = validateCustomObjectDefinition(object);
    if (!result.valid) throw new MetadataValidationError(result.errors);
  };

  const assertValidValues = (
    object: CustomObjectDefinition,
    values: MetadataValues
  ) => {
    const result = validateCustomRecordValues(object, values ?? {});
    if (!result.valid) throw new MetadataValidationError(result.errors);
  };

  /** Stored values over field defaults, defined fields only. */
  const withDefaults = (
    object: CustomObjectDefinition,
    record: CustomRecord
  ): CustomRecord => ({
    ...record,
    values: effectiveMetadataValues(
      object.fields.map((field) => ({ ...field, resource: object.name })),
      record.values
    ),
  });

  const split = <T,>(args: unknown[], method: string) => {
    const scoped = isScope(args[0]);
    return {
      scope: resolveScope(scoped ? (args[0] as PluginTenantScope) : undefined, method),
      rest: (scoped ? args.slice(1) : args) as T[],
    };
  };

  const service: CustomObjectService = {
    async listObjects(...args: any[]) {
      const { scope } = split(args, "listObjects");
      return effectiveFor(scope);
    },

    async getObject(...args: any[]) {
      const { scope, rest } = split<string>(args, "getObject");
      return (await effectiveFor(scope)).find((o) => o.name === rest[0]);
    },

    async createObject(...args: any[]) {
      const { scope, rest } = split<CustomObjectDefinition>(args, "createObject");
      const object = rest[0]!;
      assertValidObject(object);
      if (scope.mode === "single" && customObjectTenantId(object) !== undefined) {
        throw new MetadataValidationError({
          tenantId:
            "tenantId is not accepted when tenancy is not enabled (single mode) — objects are just objects there.",
        });
      }
      return objects.create(scope, object);
    },

    async updateObject(...args: any[]) {
      const { scope, rest } = split<any>(args, "updateObject");
      const [name, patch] = rest as [string, Partial<CustomObjectDefinition>];
      const existing = await writableObject(scope, name);
      if (!existing) return undefined;
      if (patch.name !== undefined && patch.name !== existing.name) {
        throw new MetadataValidationError({
          name: "name is immutable; an object cannot be renamed (records address it by name).",
        });
      }
      if (
        patch.tenantId !== undefined &&
        customObjectTenantId(patch as CustomObjectDefinition) !==
          customObjectTenantId(existing)
      ) {
        throw new PluginTenantConflictError(
          "tenantId is immutable; an object cannot be moved to another tenant."
        );
      }
      const merged = {
        ...existing,
        ...patch,
        id: existing.id,
        name: existing.name,
        tenantId: existing.tenantId,
      };
      assertValidObject(merged);
      return objects.update(scope, existing.id, patch);
    },

    async deleteObject(...args: any[]) {
      const { scope, rest } = split<string>(args, "deleteObject");
      const name = rest[0]!;
      const existing = await writableObject(scope, name);
      if (!existing) return false;
      // Block while records exist: a tenant's own object checks its
      // own records; the operator deleting a shared object checks
      // every tenant's (system count); single checks plain records.
      const count = await records.count(scope, name);
      if (count > 0) throw new CustomObjectInUseError(name, count);
      return objects.delete(scope, existing.id);
    },

    async listRecords(...args: any[]) {
      const { scope, rest } = split<any>(args, "listRecords");
      const [objectName, query] = rest as [string, CustomRecordQuery | undefined];
      const object = await requireObject(scope, objectName);
      const rows = await records.list(scope, objectName);
      // Query sees effective values (defaults applied), so filtering
      // by a defaulted field matches records that never stored it.
      const effective = rows.map((r) => withDefaults(object, r));
      return applyCustomRecordQuery(object, effective, query ?? {});
    },

    async getRecord(...args: any[]) {
      const { scope, rest } = split<string>(args, "getRecord");
      const [objectName, id] = rest as [string, string];
      const object = await requireObject(scope, objectName);
      const record = await records.get(scope, id);
      if (!record || record.objectName !== objectName) return undefined;
      return withDefaults(object, record);
    },

    async createRecord(...args: any[]) {
      const { scope, rest } = split<any>(args, "createRecord");
      const [objectName, values, id] = rest as [
        string,
        MetadataValues,
        string | undefined,
      ];
      const object = await requireObject(scope, objectName);
      assertValidValues(object, values ?? {});
      const now = Date.now();
      const record = await records.create(scope, {
        id:
          id ||
          `cr_${now}_${Math.random().toString(36).substring(2, 9)}`,
        // Operator creating under a tenant-owned object stamps that
        // tenant; under a shared object the record is shared/plain
        // (visible to no tenant — routes never do this, records are
        // tenant-facing there).
        tenantId:
          scope.mode === "system" ? customObjectTenantId(object) : undefined,
        objectName,
        values: { ...(values ?? {}) },
        createdAt: now,
        updatedAt: now,
      });
      return withDefaults(object, record);
    },

    async replaceRecord(...args: any[]) {
      const { scope, rest } = split<any>(args, "replaceRecord");
      const [objectName, id, values] = rest as [string, string, MetadataValues];
      const object = await requireObject(scope, objectName);
      const existing = await records.get(scope, id);
      if (!existing || existing.objectName !== objectName) return undefined;
      assertValidValues(object, values ?? {});
      const updated = await records.update(scope, id, { ...(values ?? {}) });
      return updated ? withDefaults(object, updated) : undefined;
    },

    async patchRecord(...args: any[]) {
      const { scope, rest } = split<any>(args, "patchRecord");
      const [objectName, id, patch] = rest as [string, string, MetadataValues];
      const object = await requireObject(scope, objectName);
      const existing = await records.get(scope, id);
      if (!existing || existing.objectName !== objectName) return undefined;
      const known = new Set(object.fields.map((f) => f.name));
      const merged: MetadataValues = {};
      // Prune keys whose field was removed from the object: the
      // current shape is authoritative on write.
      for (const [key, value] of Object.entries(existing.values)) {
        if (known.has(key)) merged[key] = value;
      }
      for (const [key, value] of Object.entries(patch ?? {})) {
        if (value === null || value === undefined) delete merged[key];
        else merged[key] = value;
      }
      assertValidValues(object, merged);
      const updated = await records.update(scope, id, merged);
      return updated ? withDefaults(object, updated) : undefined;
    },

    async deleteRecord(...args: any[]) {
      const { scope, rest } = split<string>(args, "deleteRecord");
      const [objectName, id] = rest as [string, string];
      await requireObject(scope, objectName);
      const existing = await records.get(scope, id);
      if (!existing || existing.objectName !== objectName) return false;
      return records.delete(scope, id);
    },
  };
  return service;
}
