/**
 * createMetadataService — the code-registration surface for metadata.
 *
 * The plugin (`createMetadataPlugin`) is a thin route/validation
 * wrapper over this service; trusted server code can use the service
 * directly. Definitions are shared — the same for all tenants,
 * registered in code or via routes, with no tenant scope. Values
 * are tenant-scoped and fail closed — an unresolved tenant never
 * falls back to another tenant's values.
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
  /** Shared definitions (same for all tenants), optionally per resource. */
  listDefinitions(resource?: string): Promise<MetadataFieldDefinition[]>;
  getDefinition(id: string): Promise<MetadataFieldDefinition | undefined>;
  defineField(
    definition: MetadataFieldDefinition
  ): Promise<MetadataFieldDefinition>;
  updateDefinition(
    id: string,
    updates: Partial<MetadataFieldDefinition>
  ): Promise<MetadataFieldDefinition | undefined>;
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
  /** Pure preview: validate values against the shared definitions. */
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

  const listDefinitions = async (resource?: string) =>
    definitions.list(resource);

  const assertValidDefinition = (definition: Partial<MetadataFieldDefinition>) => {
    const result = validateMetadataDefinition(definition);
    if (!result.valid) throw new MetadataValidationError(result.errors);
  };

  const assertValidValues = async (
    resource: string,
    values: MetadataValues
  ) => {
    const defs = await listDefinitions(resource);
    const result = validateMetadataValues(defs, values);
    if (!result.valid) throw new MetadataValidationError(result.errors);
    return defs;
  };

  const getDefinition = async (id: string) => definitions.get(id);

  return {
    resources: Object.freeze(Object.keys(valueStores)),
    isEnabled: (resource) => resource in valueStores,

    listDefinitions,

    getDefinition,

    async defineField(definition) {
      requireValueStore(definition.resource);
      assertValidDefinition(definition);
      const { tenantId: _legacyTenant, ...rest } = definition as any;
      return definitions.create(rest);
    },

    async updateDefinition(id, updates) {
      const existing = await getDefinition(id);
      if (!existing) return undefined;
      const { tenantId: _legacyTenant, ...rest } = updates as any;
      const merged = { ...existing, ...rest, id };
      requireValueStore(merged.resource);
      assertValidDefinition(merged);
      return definitions.update(id, rest);
    },

    async deleteDefinition(id) {
      const existing = await getDefinition(id);
      if (!existing) return false;
      return definitions.delete(id);
    },

    async getValues(scope, resource, recordId) {
      const store = requireValueStore(resource);
      const [defs, record] = await Promise.all([
        listDefinitions(resource),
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
      const defs = await listDefinitions(resource);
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
      await assertValidValues(resource, values ?? {});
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
      await assertValidValues(resource, merged);
      return store.set(scope, String(recordId), merged);
    },

    async deleteValues(scope, resource, recordId) {
      const store = requireValueStore(resource);
      return store.delete(scope, String(recordId));
    },

    async validate(resource, values) {
      requireValueStore(resource);
      const defs = await listDefinitions(resource);
      return validateMetadataValues(defs, values ?? {});
    },
  };
}
