/**
 * Metadata persistence ports (RFC 0002 §3.1 — no schema is imposed;
 * the factories in `./schema/*` define the canonical row shapes and
 * the developer owns the migration).
 *
 * Two ports, two tables:
 *
 * - {@link MetadataDefinitionStore} — typed field definitions, one
 *   table (default `metadata_definitions`). Tenancy is opt-in: in
 *   single-tenant deployments definitions are just definitions and
 *   carry no tenant. With tenancy enabled a definition is shared
 *   (no `tenantId`, operator-managed base shape) or one tenant's own,
 *   shadowing the shared definition with the same `(resource, name)`
 *   for that tenant only (overlay — see `effectiveDefinitions` in
 *   contracts). Every operation takes an explicit
 *   {@link PluginTenantScope}: a tenant scope sees shared + its own,
 *   {@link SYSTEM_TENANT_SCOPE} is the operator scope (shared writes;
 *   raw list/get enumerate every row for maintenance), and the
 *   single-tenant scope sees only plain (unstamped) definitions.
 * - {@link MetadataValueStore} — values for ONE resource, in that
 *   resource's own `<resource>_metadatas` table (e.g.
 *   `purchase_order_metadatas`): one row per record holding a JSON
 *   values object. The developer passes one value store per
 *   metadata-enabled resource, explicitly — there is no implicit
 *   in-memory default and no shared all-resources values table.
 */

import type {
  CustomObjectDefinition,
  CustomRecord,
  MetadataFieldDefinition,
  MetadataRecord,
  MetadataValues,
  PluginTenantScope,
} from "@honocube/contracts";
import {
  PluginTenantConflictError,
  tagMemoryStore,
  tenantScopeMatches,
} from "@honocube/contracts";

/** Normalized owning tenant of a definition; `undefined` = shared/plain. */
export function definitionTenantId(
  definition: Pick<MetadataFieldDefinition, "tenantId">
): string | undefined {
  return definition.tenantId ? definition.tenantId : undefined;
}

/**
 * A definition already exists for (tenant, resource, name) — one per
 * field per owner: the shared set and each tenant may each define
 * the same `(resource, name)` (the tenant's shadows the shared one),
 * but never two within the same owner. The Drizzle tables enforce
 * this with a unique index; the memory store enforces the same rule
 * so behaviour does not depend on the store.
 */
export class MetadataDefinitionDuplicateError extends Error {
  readonly status = 409;
  readonly code = "METADATA_DEFINITION_DUPLICATE";
  constructor(resource: string, name: string, tenantId?: string) {
    super(
      `A metadata field named "${name}" already exists for resource "${resource}"` +
        (tenantId ? ` for tenant "${tenantId}".` : " (shared definitions).")
    );
    this.name = "MetadataDefinitionDuplicateError";
  }
}

export function isMetadataDefinitionDuplicateError(
  error: unknown
): error is MetadataDefinitionDuplicateError {
  return (
    error instanceof MetadataDefinitionDuplicateError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "METADATA_DEFINITION_DUPLICATE")
  );
}

/** Throws MetadataDefinitionDuplicateError on a (tenant, resource, name) clash. */
export function assertNoDuplicateDefinition(
  existing: Iterable<MetadataFieldDefinition>,
  candidate: MetadataFieldDefinition
): void {
  for (const def of existing) {
    if (
      def.id !== candidate.id &&
      def.resource === candidate.resource &&
      def.name === candidate.name &&
      definitionTenantId(def) === definitionTenantId(candidate)
    ) {
      throw new MetadataDefinitionDuplicateError(
        candidate.resource,
        candidate.name,
        definitionTenantId(candidate)
      );
    }
  }
}

/**
 * Can `scope` see this definition? Tenant scope: shared + its own.
 * System scope: every row (operator maintenance). Single scope:
 * plain definitions only — tenant-stamped rows are not part of a
 * non-tenant deployment and stay invisible rather than leaking in.
 */
export function definitionVisibleTo(
  scope: PluginTenantScope,
  definition: Pick<MetadataFieldDefinition, "tenantId">
): boolean {
  const owner = definitionTenantId(definition);
  if (scope.mode === "system") return true;
  if (scope.mode === "single") return owner === undefined;
  return owner === undefined || owner === scope.tenantId;
}

/**
 * Can `scope` update/delete this definition? A tenant manages only
 * its own (never the shared shape, never another tenant's); the
 * operator (system scope) manages only shared definitions over this
 * port — a tenant's definitions are that tenant's to manage (trusted
 * code can still seed/register them via `create` under system scope,
 * or act under the tenant's own scope). Single scope: plain only.
 */
export function definitionWritableBy(
  scope: PluginTenantScope,
  definition: Pick<MetadataFieldDefinition, "tenantId">
): boolean {
  const owner = definitionTenantId(definition);
  if (scope.mode === "system" || scope.mode === "single") {
    return owner === undefined;
  }
  return owner === scope.tenantId;
}

/**
 * The tenant stamp a `create` under `scope` writes, validating the
 * definition's own `tenantId` against the scope. Tenant scope stamps
 * itself (a mismatched `tenantId` in the definition is a conflict —
 * the body/code never chooses another tenant). System scope is
 * trusted operator code: the definition's `tenantId` stands (absent
 * = shared, present = seeding that tenant's definition). Single
 * scope rejects a `tenantId` loudly: tenancy is not enabled, so
 * there is no tenant to stamp.
 */
export function definitionStampForScope(
  scope: PluginTenantScope,
  definition: Pick<MetadataFieldDefinition, "id" | "tenantId">
): string | undefined {
  const declared = definitionTenantId(definition);
  if (scope.mode === "single") {
    if (declared !== undefined) {
      throw new Error(
        `Metadata definition "${definition.id}" carries tenantId "${declared}", ` +
          "but tenancy is not enabled (single mode) — definitions are just " +
          "definitions there. Remove tenantId, or enable tenancy."
      );
    }
    return undefined;
  }
  if (scope.mode === "multi") {
    if (declared !== undefined && declared !== scope.tenantId) {
      throw new PluginTenantConflictError(
        "Definition tenant does not match the caller's tenant scope."
      );
    }
    return scope.tenantId;
  }
  return declared;
}

/**
 * Create/register guard shared by the definition stores: reusing an
 * id owned by a different owner (another tenant, or shared vs
 * tenant) is a 409 conflict, never an overwrite or a move. Same
 * owner re-registering the same id overwrites (seed-at-boot).
 */
export function assertDefinitionCreateAllowed(
  existing: Pick<MetadataFieldDefinition, "tenantId"> | undefined,
  stamp: string | undefined
): void {
  if (existing && definitionTenantId(existing) !== stamp) {
    throw new PluginTenantConflictError(
      "A metadata definition with this id already exists under another tenant (or as a shared definition)."
    );
  }
}

export interface MetadataDefinitionStore {
  /**
   * Raw definitions visible to `scope` (tenant: shared + own;
   * system: every row; single: plain only), optionally per
   * resource. The service overlays shared + own into the effective
   * set; the store never hides a shadowed shared row.
   */
  list(
    scope: PluginTenantScope,
    resource?: string
  ): MetadataFieldDefinition[] | Promise<MetadataFieldDefinition[]>;
  /** One definition visible to `scope`; another tenant's reads as absent. */
  get(
    scope: PluginTenantScope,
    id: string
  ): (MetadataFieldDefinition | undefined) | Promise<MetadataFieldDefinition | undefined>;
  /**
   * Register a definition under `scope` (see
   * {@link definitionStampForScope} for stamping). Same id + same
   * owner overwrites (seed semantics); id reuse across owners
   * throws {@link PluginTenantConflictError}; a second definition
   * for the same (tenant, resource, name) throws
   * {@link MetadataDefinitionDuplicateError}.
   */
  create(
    scope: PluginTenantScope,
    definition: MetadataFieldDefinition
  ): MetadataFieldDefinition | Promise<MetadataFieldDefinition>;
  /**
   * Update a definition `scope` may write (see
   * {@link definitionWritableBy}); anything else reads as absent
   * (`undefined`). `tenantId` is immutable — a patch naming a
   * different tenant throws {@link PluginTenantConflictError}.
   */
  update(
    scope: PluginTenantScope,
    id: string,
    updates: Partial<MetadataFieldDefinition>
  ): (MetadataFieldDefinition | undefined) | Promise<MetadataFieldDefinition | undefined>;
  /** Delete a definition `scope` may write; otherwise `false`. */
  delete(scope: PluginTenantScope, id: string): boolean | Promise<boolean>;
  /**
   * Clear definitions `scope` owns: a tenant clears only its own
   * (never shared), system clears every row, single clears plain.
   */
  clear(scope: PluginTenantScope): void | Promise<void>;
  /**
   * Rebinds the store to the mutation's active database transaction
   * (Drizzle store), so definition reads inside the writeSink do not
   * go through a second connection while the transaction is open
   * (single-connection drivers refuse that outright).
   */
  inTransaction?(tx: any): MetadataDefinitionStore;
}

export function createMemoryMetadataDefinitionStore(
  initialDefinitions: MetadataFieldDefinition[] = []
): MetadataDefinitionStore {
  const store = new Map<string, MetadataFieldDefinition>();

  for (const def of initialDefinitions) {
    const item = { ...def, tenantId: definitionTenantId(def) };
    assertNoDuplicateDefinition(store.values(), item);
    store.set(item.id, item);
  }

  const visible = (scope: PluginTenantScope, id: string) => {
    const item = store.get(id);
    return item && definitionVisibleTo(scope, item) ? { ...item } : undefined;
  };

  return tagMemoryStore(
    {
      list(scope, resource) {
        let items = Array.from(store.values()).filter((d) =>
          definitionVisibleTo(scope, d)
        );
        if (resource) items = items.filter((d) => d.resource === resource);
        items.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
        return items.map((d) => ({ ...d }));
      },
      get(scope, id) {
        return visible(scope, id);
      },
      create(scope, definition) {
        const stamp = definitionStampForScope(scope, definition);
        const item: MetadataFieldDefinition = {
          ...definition,
          tenantId: stamp,
          id:
            definition.id ||
            `md_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        };
        assertDefinitionCreateAllowed(store.get(item.id), stamp);
        assertNoDuplicateDefinition(store.values(), item);
        store.set(item.id, item);
        return { ...item };
      },
      update(scope, id, updates) {
        const existing = store.get(id);
        if (!existing || !definitionWritableBy(scope, existing)) {
          return undefined;
        }
        if (
          updates.tenantId !== undefined &&
          definitionTenantId(updates as MetadataFieldDefinition) !==
            definitionTenantId(existing)
        ) {
          throw new PluginTenantConflictError(
            "tenantId is immutable; a definition cannot be moved to another tenant."
          );
        }
        const updated = { ...existing, ...updates, id, tenantId: existing.tenantId };
        assertNoDuplicateDefinition(store.values(), updated);
        store.set(id, updated);
        return { ...updated };
      },
      delete(scope, id) {
        const existing = store.get(id);
        if (!existing || !definitionWritableBy(scope, existing)) return false;
        return store.delete(id);
      },
      clear(scope) {
        for (const [id, def] of store) {
          const owned =
            scope.mode === "system"
              ? true
              : definitionWritableBy(scope, def);
          if (owned) store.delete(id);
        }
      },
    },
    "metadata.definitions"
  );
}

/**
 * Values for one resource. The store is bound to its resource at
 * construction (the table IS the resource scope — there is no
 * resource column to filter or leak across), so operations take only
 * the tenant scope and the record id. One row per (record, tenant);
 * `set` is an upsert of the whole values object. Validation against
 * definitions is the service's job, not the store's.
 */
export interface MetadataValueStore {
  /** The resource this store's table belongs to. */
  readonly resource: string;
  get(
    scope: PluginTenantScope,
    recordId: string
  ): (MetadataRecord | undefined) | Promise<MetadataRecord | undefined>;
  set(
    scope: PluginTenantScope,
    recordId: string,
    values: MetadataValues
  ): MetadataRecord | Promise<MetadataRecord>;
  delete(scope: PluginTenantScope, recordId: string): boolean | Promise<boolean>;
  clear(scope: PluginTenantScope): void | Promise<void>;
  /**
   * Rebinds the store to the mutation's active database transaction
   * (Drizzle store), so payload metadata written through the kernel
   * writeSink commits or rolls back with the record. Stores without
   * this (memory/custom) are deferred to after-commit by the plugin —
   * never written during an open transaction/batch they cannot join.
   */
  inTransaction?(tx: any): MetadataValueStore;
  /**
   * Builds (does not execute) the upsert statement for one values
   * row, bound to the mutation's db, so the kernel can enlist it in
   * the same atomic driver batch as the record write. Requires the
   * gist's unique `(record_id, tenant_id)` index. `recordId` may be a
   * SQL parent-id expression in batch mode.
   */
  enlistSetStatement?(
    scope: PluginTenantScope,
    recordId: string | unknown,
    values: MetadataValues,
    tx: any
  ): any;
}

export function createMemoryMetadataValueStore(resource: string): MetadataValueStore {
  if (!resource || typeof resource !== "string") {
    throw new Error(
      "createMemoryMetadataValueStore: resource is required — a value store belongs to exactly one resource."
    );
  }
  const rows = new Map<string, MetadataRecord>();
  const key = (tenantId: string | undefined, recordId: string) =>
    `${tenantId ?? ""}\0${recordId}`;

  return tagMemoryStore(
    {
      resource,
      get(scope, recordId) {
        for (const row of rows.values()) {
          if (row.recordId === recordId && tenantScopeMatches(scope, row.tenantId)) {
            return { ...row, values: { ...row.values } };
          }
        }
        return undefined;
      },
      set(scope, recordId, values) {
        const tenantId = scope.mode === "system" ? undefined : scope.tenantId;
        const existing = rows.get(key(tenantId, recordId));
        const now = Date.now();
        const row: MetadataRecord = {
          resource,
          recordId,
          tenantId,
          values: { ...values },
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };
        rows.set(key(tenantId, recordId), row);
        return { ...row, values: { ...row.values } };
      },
      delete(scope, recordId) {
        for (const [k, row] of rows) {
          if (row.recordId === recordId && tenantScopeMatches(scope, row.tenantId)) {
            return rows.delete(k);
          }
        }
        return false;
      },
      clear(scope) {
        for (const [k, row] of rows) {
          if (tenantScopeMatches(scope, row.tenantId)) rows.delete(k);
        }
      },
    },
    `metadata.values.${resource}`
  );
}

/**
 * Custom objects (dynamic, runtime-defined) — the second half of
 * this package, opt-in via explicit stores exactly like metadata
 * values: a developer who never passes custom-object stores gets no
 * tables and no routes.
 *
 * - {@link CustomObjectStore} — object definitions, one table
 *   (default `custom_objects`). Same tenancy shape as definitions:
 *   single mode objects are just objects; multi mode an object is
 *   shared (no `tenantId`, operator-managed) or one tenant's own,
 *   shadowing the shared object with the same `name` for that
 *   tenant only. Visibility/writability/stamping reuse the
 *   definition rules above verbatim.
 * - {@link CustomRecordStore} — records for every object in one
 *   generic table (default `custom_records`), one JSON values
 *   object per record. Records belong to the writing tenant in
 *   multi mode (a shared object never means shared records); the
 *   system scope enumerates across tenants for operator
 *   maintenance, single scope sees plain records only.
 */

/** Normalized owning tenant of an object/record; `undefined` = shared/plain. */
export function customObjectTenantId(
  item: Pick<CustomObjectDefinition, "tenantId">
): string | undefined {
  return item.tenantId ? item.tenantId : undefined;
}

/**
 * An object already exists for (tenant, name) — the shared set and
 * each tenant may each define the same `name` (the tenant's shadows
 * the shared one), but never two within the same owner. Enforced by
 * the unique index and by the memory store alike.
 */
export class CustomObjectDuplicateError extends Error {
  readonly status = 409;
  readonly code = "CUSTOM_OBJECT_DUPLICATE";
  constructor(name: string, tenantId?: string) {
    super(
      `A custom object named "${name}" already exists` +
        (tenantId ? ` for tenant "${tenantId}".` : " (shared objects).")
    );
    this.name = "CustomObjectDuplicateError";
  }
}

export function isCustomObjectDuplicateError(
  error: unknown
): error is CustomObjectDuplicateError {
  return (
    error instanceof CustomObjectDuplicateError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "CUSTOM_OBJECT_DUPLICATE")
  );
}

/** Throws CustomObjectDuplicateError on a (tenant, name) clash. */
export function assertNoDuplicateCustomObject(
  existing: Iterable<CustomObjectDefinition>,
  candidate: CustomObjectDefinition
): void {
  for (const object of existing) {
    if (
      object.id !== candidate.id &&
      object.name === candidate.name &&
      customObjectTenantId(object) === customObjectTenantId(candidate)
    ) {
      throw new CustomObjectDuplicateError(
        candidate.name,
        customObjectTenantId(candidate)
      );
    }
  }
}

export interface CustomObjectStore {
  /**
   * Raw objects visible to `scope` (tenant: shared + own; system:
   * every row; single: plain only). The service overlays shared +
   * own into the effective set; the store never hides a shadowed
   * shared row.
   */
  list(
    scope: PluginTenantScope
  ): CustomObjectDefinition[] | Promise<CustomObjectDefinition[]>;
  /** One object visible to `scope`; another tenant's reads as absent. */
  get(
    scope: PluginTenantScope,
    id: string
  ): (CustomObjectDefinition | undefined) | Promise<CustomObjectDefinition | undefined>;
  /**
   * Register an object under `scope` (stamping as
   * {@link definitionStampForScope}). Same id + same owner
   * overwrites (seed semantics); id reuse across owners throws
   * {@link PluginTenantConflictError}; a second object with the
   * same (tenant, name) throws {@link CustomObjectDuplicateError}.
   */
  create(
    scope: PluginTenantScope,
    object: CustomObjectDefinition
  ): CustomObjectDefinition | Promise<CustomObjectDefinition>;
  /**
   * Update an object `scope` may write (tenant: its own; operator:
   * shared; single: plain); anything else reads as absent.
   * `tenantId` and `name` are immutable.
   */
  update(
    scope: PluginTenantScope,
    id: string,
    updates: Partial<CustomObjectDefinition>
  ): (CustomObjectDefinition | undefined) | Promise<CustomObjectDefinition | undefined>;
  /** Delete an object `scope` may write; otherwise `false`. */
  delete(scope: PluginTenantScope, id: string): boolean | Promise<boolean>;
  /** Clear objects `scope` owns (tenant: own; system: all; single: plain). */
  clear(scope: PluginTenantScope): void | Promise<void>;
}

const cloneObject = (object: CustomObjectDefinition): CustomObjectDefinition => ({
  ...object,
  fields: object.fields.map((field) => ({
    ...field,
    options: field.options ? [...field.options] : undefined,
  })),
});

export function createMemoryCustomObjectStore(
  initialObjects: CustomObjectDefinition[] = []
): CustomObjectStore {
  const store = new Map<string, CustomObjectDefinition>();
  for (const object of initialObjects) {
    const item = cloneObject({ ...object, tenantId: customObjectTenantId(object) });
    assertNoDuplicateCustomObject(store.values(), item);
    store.set(item.id, item);
  }

  return tagMemoryStore(
    {
      list(scope) {
        return Array.from(store.values())
          .filter((o) => definitionVisibleTo(scope, o))
          .sort((a, b) => a.name.localeCompare(b.name))
          .map(cloneObject);
      },
      get(scope, id) {
        const item = store.get(id);
        return item && definitionVisibleTo(scope, item)
          ? cloneObject(item)
          : undefined;
      },
      create(scope, object) {
        const stamp = definitionStampForScope(scope, object);
        const now = Date.now();
        const existing = object.id ? store.get(object.id) : undefined;
        const item: CustomObjectDefinition = cloneObject({
          ...object,
          tenantId: stamp,
          id:
            object.id ||
            `co_${now}_${Math.random().toString(36).substring(2, 7)}`,
          createdAt: existing?.createdAt ?? object.createdAt ?? now,
          updatedAt: now,
        });
        assertDefinitionCreateAllowed(existing, stamp);
        assertNoDuplicateCustomObject(store.values(), item);
        store.set(item.id, item);
        return cloneObject(item);
      },
      update(scope, id, updates) {
        const existing = store.get(id);
        if (!existing || !definitionWritableBy(scope, existing)) return undefined;
        if (
          updates.tenantId !== undefined &&
          customObjectTenantId(updates as CustomObjectDefinition) !==
            customObjectTenantId(existing)
        ) {
          throw new PluginTenantConflictError(
            "tenantId is immutable; an object cannot be moved to another tenant."
          );
        }
        if (updates.name !== undefined && updates.name !== existing.name) {
          throw new PluginTenantConflictError(
            "name is immutable; an object cannot be renamed (records address it by name)."
          );
        }
        const updated = cloneObject({
          ...existing,
          ...updates,
          id,
          name: existing.name,
          tenantId: existing.tenantId,
          createdAt: existing.createdAt,
          updatedAt: Date.now(),
        });
        assertNoDuplicateCustomObject(store.values(), updated);
        store.set(id, updated);
        return cloneObject(updated);
      },
      delete(scope, id) {
        const existing = store.get(id);
        if (!existing || !definitionWritableBy(scope, existing)) return false;
        return store.delete(id);
      },
      clear(scope) {
        for (const [id, object] of store) {
          const owned =
            scope.mode === "system" ? true : definitionWritableBy(scope, object);
          if (owned) store.delete(id);
        }
      },
    },
    "metadata.customObjects"
  );
}

/**
 * Records for every custom object. Validation against the object's
 * fields and query semantics (filter/search/sort/pagination) are
 * the service's job; the store scopes by tenant + object (the
 * `(tenant_id, object_name)` index is the access path) and never
 * returns another tenant's records to a tenant scope.
 */
export interface CustomRecordStore {
  /** Records of one object visible to `scope`. */
  list(
    scope: PluginTenantScope,
    objectName: string
  ): CustomRecord[] | Promise<CustomRecord[]>;
  /** One record visible to `scope`; another tenant's reads as absent. */
  get(
    scope: PluginTenantScope,
    id: string
  ): (CustomRecord | undefined) | Promise<CustomRecord | undefined>;
  /**
   * Insert a record under `scope`. A tenant scope stamps itself; a
   * mismatched `tenantId` in the record is a conflict. Reusing an
   * id owned by another tenant/object is a 409, never an overwrite.
   */
  create(
    scope: PluginTenantScope,
    record: CustomRecord
  ): CustomRecord | Promise<CustomRecord>;
  /**
   * Replace a record's values (scope must own it; system scope is
   * operator maintenance). `tenantId`/`objectName` are immutable.
   */
  update(
    scope: PluginTenantScope,
    id: string,
    values: MetadataValues
  ): (CustomRecord | undefined) | Promise<CustomRecord | undefined>;
  /** Delete a record `scope` owns; otherwise `false`. */
  delete(scope: PluginTenantScope, id: string): boolean | Promise<boolean>;
  /**
   * How many records of `objectName` exist for `scope` (tenant: its
   * own; system: every tenant's — the operator delete guard;
   * single: plain).
   */
  count(scope: PluginTenantScope, objectName: string): number | Promise<number>;
  /** Clear records `scope` owns, optionally for one object. */
  clear(scope: PluginTenantScope, objectName?: string): void | Promise<void>;
}

/** A record id already exists (same tenant/object, or a conflicting reuse). */
export class CustomRecordDuplicateError extends Error {
  readonly status = 409;
  readonly code = "CUSTOM_RECORD_DUPLICATE";
  constructor(id: string) {
    super(`A custom record with id "${id}" already exists.`);
    this.name = "CustomRecordDuplicateError";
  }
}

export function isCustomRecordDuplicateError(
  error: unknown
): error is CustomRecordDuplicateError {
  return (
    error instanceof CustomRecordDuplicateError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "CUSTOM_RECORD_DUPLICATE")
  );
}

/**
 * Can `scope` see/own this record? Records are stricter than
 * definitions: there is no shared-record visibility for tenants —
 * a tenant sees only its own, single sees plain, system sees all
 * (operator maintenance).
 */
export function customRecordVisibleTo(
  scope: PluginTenantScope,
  record: Pick<CustomRecord, "tenantId">
): boolean {
  if (scope.mode === "system") return true;
  if (scope.mode === "single") return !record.tenantId;
  return record.tenantId === scope.tenantId;
}

/**
 * The tenant stamp a record `create` under `scope` writes. Tenant
 * scope stamps itself (mismatch = conflict); single rejects a
 * `tenantId` loudly; system is trusted operator code and the
 * record's stamp stands (absent = shared/plain record, visible to
 * no tenant).
 */
export function customRecordStampForScope(
  scope: PluginTenantScope,
  record: Pick<CustomRecord, "id" | "tenantId">
): string | undefined {
  const declared = record.tenantId ? record.tenantId : undefined;
  if (scope.mode === "single") {
    if (declared !== undefined) {
      throw new Error(
        `Custom record "${record.id}" carries tenantId "${declared}", but ` +
          "tenancy is not enabled (single mode) — records are just records " +
          "there. Remove tenantId, or enable tenancy."
      );
    }
    return undefined;
  }
  if (scope.mode === "multi") {
    if (declared !== undefined && declared !== scope.tenantId) {
      throw new PluginTenantConflictError(
        "Record tenant does not match the caller's tenant scope."
      );
    }
    return scope.tenantId;
  }
  return declared;
}

const cloneRecord = (record: CustomRecord): CustomRecord => ({
  ...record,
  values: { ...record.values },
});

export function createMemoryCustomRecordStore(
  initialRecords: CustomRecord[] = []
): CustomRecordStore {
  const store = new Map<string, CustomRecord>();
  for (const record of initialRecords) {
    store.set(record.id, cloneRecord(record));
  }

  return tagMemoryStore(
    {
      list(scope, objectName) {
        return Array.from(store.values())
          .filter(
            (r) => r.objectName === objectName && customRecordVisibleTo(scope, r)
          )
          .map(cloneRecord);
      },
      get(scope, id) {
        const item = store.get(id);
        return item && customRecordVisibleTo(scope, item)
          ? cloneRecord(item)
          : undefined;
      },
      create(scope, record) {
        const stamp = customRecordStampForScope(scope, record);
        const existing = store.get(record.id);
        if (existing) {
          if (
            customObjectTenantId(existing) !== stamp ||
            existing.objectName !== record.objectName
          ) {
            throw new PluginTenantConflictError(
              "A custom record with this id already exists under another tenant or object."
            );
          }
          throw new CustomRecordDuplicateError(record.id);
        }
        const item = cloneRecord({ ...record, tenantId: stamp });
        store.set(item.id, item);
        return cloneRecord(item);
      },
      update(scope, id, values) {
        const existing = store.get(id);
        if (!existing || !customRecordVisibleTo(scope, existing)) return undefined;
        const updated = cloneRecord({
          ...existing,
          values: { ...values },
          updatedAt: Date.now(),
        });
        store.set(id, updated);
        return cloneRecord(updated);
      },
      delete(scope, id) {
        const existing = store.get(id);
        if (!existing || !customRecordVisibleTo(scope, existing)) return false;
        return store.delete(id);
      },
      count(scope, objectName) {
        return Array.from(store.values()).filter(
          (r) => r.objectName === objectName && customRecordVisibleTo(scope, r)
        ).length;
      },
      clear(scope, objectName) {
        for (const [id, record] of store) {
          if (
            customRecordVisibleTo(scope, record) &&
            (objectName === undefined || record.objectName === objectName)
          ) {
            store.delete(id);
          }
        }
      },
    },
    "metadata.customRecords"
  );
}
