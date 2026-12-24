/**
 * createMetadataService — the code-registration surface for metadata.
 *
 * The plugin (`createMetadataPlugin`) is a thin route/validation
 * wrapper over this service; trusted server code can use the service
 * directly with explicit tenant scopes. Definitions are the same for
 * all tenants (registered in code or via routes); definition and
 * value rows are tenant-scoped and fail closed — an unresolved tenant
 * never falls back to another tenant's (or global) metadata.
 */

import type {
  MetadataFieldDefinition,
  MetadataRecord,
  MetadataValues,
  PluginTenantScope,
} from "@honocube/contracts";
import {
  MetadataValidationError,
  effectiveMetadataValues,
  tenantScopeMatches,
  validateMetadataDefinition,
  validateMetadataValues,
} from "@honocube/contracts";
import type { MetadataDefinitionStore, MetadataValueStore } from "./store.js";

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
}

export interface MetadataService {
  /** Resources with a value store registered (metadata-enabled). */
  readonly resources: readonly string[];
  isEnabled(resource: string): boolean;
  listDefinitions(
    scope: PluginTenantScope,
    resource?: string
  ): Promise<MetadataFieldDefinition[]>;
  getDefinition(
    scope: PluginTenantScope,
    id: string
  ): Promise<MetadataFieldDefinition | undefined>;
  defineField(
    scope: PluginTenantScope,
    definition: MetadataFieldDefinition
  ): Promise<MetadataFieldDefinition>;
  updateDefinition(
    scope: PluginTenantScope,
    id: string,
    updates: Partial<MetadataFieldDefinition>
  ): Promise<MetadataFieldDefinition | undefined>;
  deleteDefinition(scope: PluginTenantScope, id: string): Promise<boolean>;
  /** Effective values (stored over defaults) for one record. */
  getValues(
    scope: PluginTenantScope,
    resource: string,
    recordId: string | number
  ): Promise<{ values: MetadataValues; record?: MetadataRecord }>;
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
  /** Pure preview: validate values against the tenant's definitions. */
  validate(
    scope: PluginTenantScope,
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

  const requireValueStore = (resource: string): MetadataValueStore => {
    const store = valueStores[resource];
    if (!store) throw new MetadataNotEnabledError(resource);
    return store;
  };

  const listDefinitions = async (scope: PluginTenantScope, resource?: string) =>
    (await definitions.list(scope, resource)).filter((d) =>
      tenantScopeMatches(scope, d.tenantId)
    );

  const assertValidDefinition = (definition: Partial<MetadataFieldDefinition>) => {
    const result = validateMetadataDefinition(definition);
    if (!result.valid) throw new MetadataValidationError(result.errors);
  };

  const assertValidValues = async (
    scope: PluginTenantScope,
    resource: string,
    values: MetadataValues
  ) => {
    const defs = await listDefinitions(scope, resource);
    const result = validateMetadataValues(defs, values);
    if (!result.valid) throw new MetadataValidationError(result.errors);
    return defs;
  };

  const getDefinition = async (scope: PluginTenantScope, id: string) => {
    const item = await definitions.get(id, scope);
    return item && tenantScopeMatches(scope, item.tenantId) ? item : undefined;
  };

  return {
    resources: Object.freeze(Object.keys(valueStores)),
    isEnabled: (resource) => resource in valueStores,

    listDefinitions,

    getDefinition,

    async defineField(scope, definition) {
      requireValueStore(definition.resource);
      assertValidDefinition(definition);
      return definitions.create(
        { ...definition, tenantId: scope.mode === "system" ? definition.tenantId : scope.tenantId },
        scope
      );
    },

    async updateDefinition(scope, id, updates) {
      const existing = await getDefinition(scope, id);
      if (!existing) return undefined;
      const merged = { ...existing, ...updates, id, tenantId: existing.tenantId };
      requireValueStore(merged.resource);
      assertValidDefinition(merged);
      return definitions.update(id, updates, scope);
    },

    async deleteDefinition(scope, id) {
      const existing = await getDefinition(scope, id);
      if (!existing) return false;
      return definitions.delete(id, scope);
    },

    async getValues(scope, resource, recordId) {
      const store = requireValueStore(resource);
      const [defs, record] = await Promise.all([
        listDefinitions(scope, resource),
        store.get(scope, String(recordId)),
      ]);
      const visible =
        record && tenantScopeMatches(scope, record.tenantId) ? record : undefined;
      return {
        values: effectiveMetadataValues(defs, visible?.values ?? {}),
        record: visible,
      };
    },

    async setValues(scope, resource, recordId, values) {
      const store = requireValueStore(resource);
      await assertValidValues(scope, resource, values ?? {});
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
      await assertValidValues(scope, resource, merged);
      return store.set(scope, String(recordId), merged);
    },

    async deleteValues(scope, resource, recordId) {
      const store = requireValueStore(resource);
      return store.delete(scope, String(recordId));
    },

    async validate(scope, resource, values) {
      requireValueStore(resource);
      const defs = await listDefinitions(scope, resource);
      return validateMetadataValues(defs, values ?? {});
    },
  };
}
