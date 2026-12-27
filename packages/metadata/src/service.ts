/**
 * createMetadataService — the code-registration surface for metadata.
 *
 * The plugin (`createMetadataPlugin`) is a thin route/validation
 * wrapper over this service; trusted server code can use the service
 * directly.
 *
 * Tenancy is opt-in (`tenancy: { mode: "single" }` for non-tenant
 * deployments — the same option the plugin takes; multi is the
 * default, matching the plugin):
 *
 * - Single mode: definitions are just definitions. Definition calls
 *   take no scope at all — `defineField(def)`, `listDefinitions()`,
 *   `validate(resource, values)` — and no tenant concept appears.
 * - Multi mode: every definition call takes an explicit
 *   {@link PluginTenantScope}. A tenant scope reads/writes that
 *   tenant's own definitions overlaid on the shared set
 *   (`effectiveDefinitions`); {@link SYSTEM_TENANT_SCOPE} is the
 *   operator scope for the shared set. A scope-less definition call
 *   in multi mode throws loudly — there is no implicit shared or
 *   all-tenants fallback.
 *
 * Values are tenant-scoped whenever tenancy is enabled and always
 * validated against the writing tenant's effective definitions.
 */

import type {
  MetadataFieldDefinition,
  MetadataRecord,
  MetadataValues,
  PluginTenancyOptions,
  PluginTenantScope,
} from "@honocube/contracts";
import {
  MetadataValidationError,
  PluginTenantConflictError,
  effectiveDefinitions,
  effectiveMetadataValues,
  singleTenantScope,
  tenantScopeMatches,
  validateMetadataDefinition,
  validateMetadataValues,
} from "@honocube/contracts";
import type { MetadataDefinitionStore, MetadataValueStore } from "./store.js";
import { definitionTenantId, definitionWritableBy } from "./store.js";

export interface MetadataServiceOptions {
  /**
   * Definition persistence — required, explicit (no implicit memory
   * default). Drizzle store from `@honocube/metadata/drizzle`, your
   * own port implementation, or `createMemoryMetadataDefinitionStore()`
   * as an explicit dev/test choice.
   */
  definitions: MetadataDefinitionStore;
  /**
   * One value store per metadata-enabled resource, keyed by resource
   * name. A resource with no value store here is not
   * metadata-enabled: defining fields or writing values for it fails
   * loudly instead of silently storing nothing.
   */
  values: Record<string, MetadataValueStore>;
  /**
   * Tenancy shape, same option as the plugin. Default multi:
   * definition calls take an explicit scope. `{ mode: "single" }`:
   * non-tenant deployment — definition calls take no scope and
   * definitions carry no tenant.
   */
  tenancy?: PluginTenancyOptions;
}

export interface MetadataService {
  /** Resources with a value store registered (metadata-enabled). */
  readonly resources: readonly string[];
  isEnabled(resource: string): boolean;
  /**
   * Effective definitions for `scope`: a tenant's shared + own
   * overlay, the shared set for the operator (system) scope.
   * Single mode: call with no scope (optionally just a resource).
   */
  listDefinitions(
    scope: PluginTenantScope,
    resource?: string
  ): Promise<MetadataFieldDefinition[]>;
  listDefinitions(resource?: string): Promise<MetadataFieldDefinition[]>;
  /**
   * One definition visible to `scope` (shared or the tenant's own;
   * another tenant's reads as absent). System scope reads any row
   * (operator maintenance). Single mode: `getDefinition(id)`.
   */
  getDefinition(
    scope: PluginTenantScope,
    id: string
  ): Promise<MetadataFieldDefinition | undefined>;
  getDefinition(id: string): Promise<MetadataFieldDefinition | undefined>;
  /**
   * Register a definition: under a tenant scope it becomes that
   * tenant's own; under the system scope it is shared unless the
   * definition carries a `tenantId` (seeding that tenant's).
   * Single mode: `defineField(definition)`.
   */
  defineField(
    scope: PluginTenantScope,
    definition: MetadataFieldDefinition
  ): Promise<MetadataFieldDefinition>;
  defineField(
    definition: MetadataFieldDefinition
  ): Promise<MetadataFieldDefinition>;
  /**
   * Update a definition the scope may write (tenant: its own;
   * operator: shared). Anything else reads as absent. Single mode:
   * `updateDefinition(id, updates)`.
   */
  updateDefinition(
    scope: PluginTenantScope,
    id: string,
    updates: Partial<MetadataFieldDefinition>
  ): Promise<MetadataFieldDefinition | undefined>;
  updateDefinition(
    id: string,
    updates: Partial<MetadataFieldDefinition>
  ): Promise<MetadataFieldDefinition | undefined>;
  /** Delete a definition the scope may write. Single: `deleteDefinition(id)`. */
  deleteDefinition(scope: PluginTenantScope, id: string): Promise<boolean>;
  deleteDefinition(id: string): Promise<boolean>;
  /** Effective values (stored over defaults) for one record. */
  getValues(
    scope: PluginTenantScope,
    resource: string,
    recordId: string | number
  ): Promise<{ values: MetadataValues; record?: MetadataRecord }>;
  /** Effective values for many records at once (list pages), by id. */
  getValuesMany(
    scope: PluginTenantScope,
    resource: string,
    recordIds: Array<string | number>
  ): Promise<Record<string, MetadataValues>>;
  /** Replace a record's values (validated as a whole). */
  setValues(
    scope: PluginTenantScope,
    resource: string,
    recordId: string | number,
    values: MetadataValues
  ): Promise<MetadataRecord>;
  /** Merge into a record's values; a `null` value removes the key. */
  patchValues(
    scope: PluginTenantScope,
    resource: string,
    recordId: string | number,
    patch: MetadataValues
  ): Promise<MetadataRecord>;
  deleteValues(
    scope: PluginTenantScope,
    resource: string,
    recordId: string | number
  ): Promise<boolean>;
  /**
   * Pure preview: validate values against the scope's effective
   * definitions. Single mode: `validate(resource, values)`.
   */
  validate(
    scope: PluginTenantScope,
    resource: string,
    values: MetadataValues
  ): Promise<{ valid: boolean; errors: Record<string, string> }>;
  validate(
    resource: string,
    values: MetadataValues
  ): Promise<{ valid: boolean; errors: Record<string, string> }>;
}

/** Thrown when metadata is used for a resource with no value store. */
export class MetadataNotEnabledError extends Error {
  readonly status = 404;
  readonly code = "METADATA_NOT_ENABLED";
  constructor(resource: string) {
    super(
      `Metadata is not enabled for resource "${resource}": no value store is ` +
        `registered for it. Enable it with metadata: true on the resource ` +
        `config and pass values: { ${resource}: <store> } to createMetadataPlugin.`
    );
    this.name = "MetadataNotEnabledError";
  }
}

export function isMetadataNotEnabledError(
  error: unknown
): error is MetadataNotEnabledError {
  return (
    error instanceof MetadataNotEnabledError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "METADATA_NOT_ENABLED")
  );
}

const isScope = (value: unknown): value is PluginTenantScope =>
  typeof value === "object" &&
  value !== null &&
  "mode" in value &&
  "tenantId" in value &&
  !("resource" in value);

export function createMetadataService(options: MetadataServiceOptions): MetadataService {
  if (!options?.definitions) {
    throw new Error(
      "createMetadataService: definitions store is required — there is no " +
        "implicit in-memory default. Pass the Drizzle store from " +
        '"@honocube/metadata/drizzle", your own port implementation, or ' +
        "createMemoryMetadataDefinitionStore() as an explicit dev/test choice."
    );
  }
  if (!options.values || typeof options.values !== "object") {
    throw new Error(
      "createMetadataService: values is required — pass one value store per " +
        "metadata-enabled resource, e.g. values: { purchase_orders: " +
        "createDrizzleMetadataValueStore({ db, table, resource }) }. " +
        "There is no implicit in-memory default."
    );
  }
  for (const [resource, store] of Object.entries(options.values)) {
    if (!store) {
      throw new Error(
        `createMetadataService: values.${resource} is missing — pass an explicit store for every metadata-enabled resource.`
      );
    }
    if (store.resource && store.resource !== resource) {
      throw new Error(
        `createMetadataService: values.${resource} is a store bound to resource "${store.resource}" — ` +
          "a value store belongs to exactly one resource (its table); register it under its own resource name."
      );
    }
  }

  const definitions = options.definitions;
  const valueStores = options.values;
  const single = options.tenancy?.mode === "single";

  /**
   * Resolves the scope a definition call runs under. Single mode
   * needs none (the fixed bucket, definitions stay unstamped).
   * Multi mode requires an explicit scope — a tenant scope for that
   * tenant's overlay, SYSTEM_TENANT_SCOPE for the shared set — and
   * a scope from the other mode is a developer error, loudly.
   */
  const resolveScope = (
    scope: PluginTenantScope | undefined,
    method: string
  ): PluginTenantScope => {
    if (scope === undefined) {
      if (single) return singleTenantScope(options.tenancy);
      throw new Error(
        `createMetadataService.${method}: a tenant scope is required when ` +
          "tenancy is enabled — pass tenantScope(tenantId) for a tenant's " +
          "definitions or SYSTEM_TENANT_SCOPE for the shared set. " +
          'Non-tenant deployments opt out with tenancy: { mode: "single" }.'
      );
    }
    if (scope.mode !== "system") {
      if (single && scope.mode === "multi") {
        throw new Error(
          `createMetadataService.${method}: got a tenant scope, but this ` +
            'service is single-tenant (tenancy: { mode: "single" }) — ' +
            "definitions carry no tenant there; call without a scope."
        );
      }
      if (!single && scope.mode === "single") {
        throw new Error(
          `createMetadataService.${method}: got the single-tenant scope, ` +
            "but tenancy is enabled on this service — pass " +
            "tenantScope(tenantId) or SYSTEM_TENANT_SCOPE."
        );
      }
    }
    return scope;
  };

  const requireValueStore = (resource: string): MetadataValueStore => {
    const store = valueStores[resource];
    if (!store) throw new MetadataNotEnabledError(resource);
    return store;
  };

  /** Effective definitions for a resolved scope (overlay in multi). */
  const effectiveFor = async (
    scope: PluginTenantScope,
    resource?: string
  ): Promise<MetadataFieldDefinition[]> => {
    const raw = await definitions.list(scope, resource);
    if (scope.mode === "single") return raw;
    const shared = raw.filter((d) => definitionTenantId(d) === undefined);
    if (scope.mode === "system") return shared;
    const own = raw.filter((d) => definitionTenantId(d) === scope.tenantId);
    return effectiveDefinitions(shared, own);
  };

  const assertValidDefinition = (definition: Partial<MetadataFieldDefinition>) => {
    const result = validateMetadataDefinition(definition);
    if (!result.valid) throw new MetadataValidationError(result.errors);
  };

  const assertValidValues = async (
    scope: PluginTenantScope,
    resource: string,
    values: MetadataValues
  ) => {
    const defs = await effectiveFor(scope, resource);
    const result = validateMetadataValues(defs, values);
    if (!result.valid) throw new MetadataValidationError(result.errors);
    return defs;
  };

  const service: MetadataService = {
    resources: Object.freeze(Object.keys(valueStores)),
    isEnabled: (resource) => resource in valueStores,

    async listDefinitions(scopeOrResource?: PluginTenantScope | string, resource?: string) {
      const scope = resolveScope(
        isScope(scopeOrResource) ? scopeOrResource : undefined,
        "listDefinitions"
      );
      return effectiveFor(
        scope,
        isScope(scopeOrResource) ? resource : scopeOrResource
      );
    },

    async getDefinition(scopeOrId: PluginTenantScope | string, maybeId?: string) {
      const scope = resolveScope(
        isScope(scopeOrId) ? scopeOrId : undefined,
        "getDefinition"
      );
      return definitions.get(scope, isScope(scopeOrId) ? maybeId! : scopeOrId);
    },

    async defineField(
      scopeOrDefinition: PluginTenantScope | MetadataFieldDefinition,
      maybeDefinition?: MetadataFieldDefinition
    ) {
      const scope = resolveScope(
        isScope(scopeOrDefinition) ? scopeOrDefinition : undefined,
        "defineField"
      );
      const definition = isScope(scopeOrDefinition)
        ? maybeDefinition!
        : scopeOrDefinition;
      requireValueStore(definition.resource);
      assertValidDefinition(definition);
      if (scope.mode === "single" && definitionTenantId(definition) !== undefined) {
        throw new MetadataValidationError({
          tenantId:
            "tenantId is not accepted when tenancy is not enabled (single mode) — definitions are just definitions there.",
        });
      }
      return definitions.create(scope, definition);
    },

    async updateDefinition(
      scopeOrId: PluginTenantScope | string,
      idOrUpdates: string | Partial<MetadataFieldDefinition>,
      maybeUpdates?: Partial<MetadataFieldDefinition>
    ) {
      const scope = resolveScope(
        isScope(scopeOrId) ? scopeOrId : undefined,
        "updateDefinition"
      );
      const id = isScope(scopeOrId) ? (idOrUpdates as string) : scopeOrId;
      const updates = isScope(scopeOrId)
        ? maybeUpdates!
        : (idOrUpdates as Partial<MetadataFieldDefinition>);
      const existing = await definitions.get(scope, id);
      if (!existing || !definitionWritableBy(scope, existing)) return undefined;
      if (
        updates.tenantId !== undefined &&
        definitionTenantId(updates as MetadataFieldDefinition) !==
          definitionTenantId(existing)
      ) {
        throw new PluginTenantConflictError(
          "tenantId is immutable; a definition cannot be moved to another tenant."
        );
      }
      const merged = { ...existing, ...updates, id, tenantId: existing.tenantId };
      requireValueStore(merged.resource);
      assertValidDefinition(merged);
      return definitions.update(scope, id, updates);
    },

    async deleteDefinition(scopeOrId: PluginTenantScope | string, maybeId?: string) {
      const scope = resolveScope(
        isScope(scopeOrId) ? scopeOrId : undefined,
        "deleteDefinition"
      );
      return definitions.delete(scope, isScope(scopeOrId) ? maybeId! : scopeOrId);
    },

    async getValues(scope, resource, recordId) {
      const store = requireValueStore(resource);
      const resolved = resolveScope(scope, "getValues");
      const [defs, record] = await Promise.all([
        effectiveFor(resolved, resource),
        store.get(scope, String(recordId)),
      ]);
      const visible =
        record && tenantScopeMatches(scope, record.tenantId) ? record : undefined;
      return {
        values: effectiveMetadataValues(defs, visible?.values ?? {}),
        record: visible,
      };
    },

    async getValuesMany(scope, resource, recordIds) {
      const store = requireValueStore(resource);
      const defs = await effectiveFor(resolveScope(scope, "getValuesMany"), resource);
      const ids = [...new Set(recordIds.map(String))];
      const entries = await Promise.all(
        ids.map(async (id) => {
          const record = await store.get(scope, id);
          const visible =
            record && tenantScopeMatches(scope, record.tenantId)
              ? record
              : undefined;
          return [
            id,
            effectiveMetadataValues(defs, visible?.values ?? {}),
          ] as const;
        })
      );
      return Object.fromEntries(entries);
    },

    async setValues(scope, resource, recordId, values) {
      const store = requireValueStore(resource);
      await assertValidValues(resolveScope(scope, "setValues"), resource, values ?? {});
      return store.set(scope, String(recordId), values ?? {});
    },

    async patchValues(scope, resource, recordId, patch) {
      const store = requireValueStore(resource);
      const existing = await store.get(scope, String(recordId));
      const current =
        existing && tenantScopeMatches(scope, existing.tenantId)
          ? existing.values
          : {};
      const merged: MetadataValues = { ...current };
      for (const [key, value] of Object.entries(patch ?? {})) {
        if (value === null || value === undefined) delete merged[key];
        else merged[key] = value;
      }
      await assertValidValues(resolveScope(scope, "patchValues"), resource, merged);
      return store.set(scope, String(recordId), merged);
    },

    async deleteValues(scope, resource, recordId) {
      const store = requireValueStore(resource);
      return store.delete(scope, String(recordId));
    },

    async validate(
      scopeOrResource: PluginTenantScope | string,
      resourceOrValues: string | MetadataValues,
      maybeValues?: MetadataValues
    ) {
      const scope = resolveScope(
        isScope(scopeOrResource) ? scopeOrResource : undefined,
        "validate"
      );
      const resource = isScope(scopeOrResource)
        ? (resourceOrValues as string)
        : scopeOrResource;
      const values = isScope(scopeOrResource)
        ? maybeValues!
        : (resourceOrValues as MetadataValues);
      requireValueStore(resource);
      const defs = await effectiveFor(scope, resource);
      return validateMetadataValues(defs, values ?? {});
    },
  };
  return service;
}
