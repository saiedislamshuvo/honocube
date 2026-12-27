import type { Collection } from "../config/collection-types.js";
import type { FieldConfig } from "../form/field-types.js";
// Metadata contracts and the pure validators live in
// @honocube/contracts (core holds no server runtime; the stores and
// plugin live in @honocube/metadata). Values ride create/update payloads
// as the nested `metadata` object when the collection mirrors the
// backend `metadata: true` opt-in (see core/contract writePayload).
import {
  type MetadataFieldType,
  type MetadataFieldDefinition,
  type MetadataValues,
  validateMetadataDefinition,
  validateMetadataValues,
  effectiveDefinitions,
  effectiveMetadataValues,
} from "@honocube/contracts";

export {
  validateMetadataDefinition,
  validateMetadataValues,
  effectiveDefinitions,
  effectiveMetadataValues,
  type MetadataFieldType,
  type MetadataFieldDefinition,
  type MetadataValues,
};

/**
 * Injects user-defined runtime metadata fields into a static collection definition.
 * Enables dynamic discovery by forms, tables, grid views, and export routines.
 *
 * Pass the tenant's effective definitions (the plugin's definition
 * list already overlays shared + own). If shared and tenant
 * definitions are passed together, the overlay is applied here too:
 * a tenant definition shadows the shared one with the same name.
 * Without tenancy definitions carry no tenant and inject as-is.
 */
export function injectMetadataIntoCollection<T extends Collection<any>>(
  collection: T,
  metadata: MetadataFieldDefinition[] = []
): T {
  if (!metadata || metadata.length === 0) {
    return collection;
  }

  const effective = effectiveDefinitions(
    metadata.filter((d) => !d.tenantId),
    metadata.filter((d) => d.tenantId)
  );
  const ordered = [...effective].sort(
    (a, b) => (a.position ?? 0) - (b.position ?? 0)
  );
  const metadataFieldMap = new Map<string, MetadataFieldDefinition>();
  for (const cf of ordered) {
    metadataFieldMap.set(cf.name, cf);
  }

  const baseGetFieldKeys = collection.getFieldKeys.bind(collection);

  const customKeys = ordered.map((cf) => cf.name);
  const baseKeys = baseGetFieldKeys();
  const allKeys = Array.from(new Set([...baseKeys, ...customKeys]));

  // Create synthesized FieldConfig for metadata fields
  const getSynthesizedField = (name: string): FieldConfig<any> | undefined => {
    const cf = metadataFieldMap.get(name);
    if (!cf) return undefined;

    const fieldConfig: any = {
      type: cf.type,
      label: cf.label,
      placeholder: cf.placeholder,
      description: cf.description,
      required: cf.required,
      ...(cf.defaultValue !== undefined ? { default: cf.defaultValue } : {}),
      ...(cf.options && cf.options.length > 0
        ? { options: cf.options.map((opt) => ({ label: opt, value: opt })) }
        : {}),
      metadata: {
        isMetadataField: true,
        metadataFieldDefinition: cf,
      },
    };

    return fieldConfig as FieldConfig<any>;
  };

  const metadataConfig: Record<string, FieldConfig<any>> = {};
  for (const cf of ordered) {
    const synthesized = getSynthesizedField(cf.name);
    if (synthesized) {
      metadataConfig[cf.name] = synthesized;
    }
  }

  const allFields = {
    ...collection.fields,
    ...metadataConfig,
  };

  const augmentedCollection: Collection<any> = {
    ...collection,
    metadata: true,
    fields: allFields,
    getFieldKeys: () => allKeys,
    getField: (key: string) => {
      if (metadataFieldMap.has(key)) {
        return getSynthesizedField(key);
      }
      return collection.getField(key);
    },
    table: collection.table
      ? {
          ...collection.table,
          columns: Array.from(new Set([...(collection.table.columns || baseKeys), ...customKeys])),
        }
      : undefined,
  };

  return Object.freeze(augmentedCollection) as unknown as T;
}

/**
 * Extracts metadata field values from a record, resolving from either record.metadata[key] or record[key].
 */
export function extractMetadata(
  record: any,
  definitions: MetadataFieldDefinition[] = []
): Record<string, any> {
  const result: Record<string, any> = {};
  if (!record || typeof record !== "object") return result;

  const nested = record.metadata && typeof record.metadata === "object" ? record.metadata : {};

  for (const def of definitions) {
    if (def.name in nested && nested[def.name] !== undefined) {
      result[def.name] = nested[def.name];
    } else if (def.name in record && record[def.name] !== undefined) {
      result[def.name] = record[def.name];
    } else if (def.defaultValue !== undefined) {
      result[def.name] = def.defaultValue;
    }
  }

  return result;
}

/**
 * Merges metadata field values into a record.
 * Supports "nested" (record.metadata) and "flat" (record[name]) modes.
 */
export function mergeMetadataWithRecord<T extends Record<string, any>>(
  record: T,
  metadataFieldValues: Record<string, any>,
  mode: "nested" | "flat" = "nested"
): T {
  if (mode === "flat") {
    return {
      ...record,
      ...metadataFieldValues,
    };
  }

  const existingNested = record.metadata && typeof record.metadata === "object" ? record.metadata : {};
  return {
    ...record,
    metadata: {
      ...existingNested,
      ...metadataFieldValues,
    },
  };
}

/**
 * Merges fetched metadata values into a record for display/editing:
 * flat keys (form fields, table columns) plus the nested `metadata`
 * object (the wire shape). Definition defaults fill absent values.
 */
export function withMetadataValues<T extends Record<string, any>>(
  record: T,
  definitions: MetadataFieldDefinition[],
  values: Record<string, any> | undefined
): T {
  if (!record || typeof record !== "object" || definitions.length === 0) {
    return record;
  }
  const effective = effectiveMetadataValues(definitions, {
    ...(record.metadata && typeof record.metadata === "object"
      ? record.metadata
      : {}),
    ...(values ?? {}),
  });
  return {
    ...record,
    ...effective,
    metadata: { ...(record.metadata ?? {}), ...effective },
  };
}
