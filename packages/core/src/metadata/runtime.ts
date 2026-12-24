import type { Collection } from "../types/collection.js";
import type { FieldConfig } from "../types/fields.js";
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
  effectiveMetadataValues,
} from "@honocube/contracts";

export {
  validateMetadataDefinition,
  validateMetadataValues,
  effectiveMetadataValues,
  type MetadataFieldType,
  type MetadataFieldDefinition,
  type MetadataValues,
};

/**
 * Injects user-defined runtime metadata fields into a static collection definition.
 * Enables dynamic discovery by forms, tables, grid views, and export routines.
 */
export function injectMetadataIntoCollection<T extends Collection<any>>(
  collection: T,
  metadata: MetadataFieldDefinition[] = []
): T {
  if (!metadata || metadata.length === 0) {
    return collection;
  }

  const metadataFieldMap = new Map<string, MetadataFieldDefinition>();
  for (const cf of metadata) {
    metadataFieldMap.set(cf.name, cf);
  }

  const baseGetFieldKeys = collection.getFieldKeys.bind(collection);

  const customKeys = metadata.map((cf) => cf.name);
  const baseKeys = baseGetFieldKeys();
  const allKeys = Array.from(new Set([...baseKeys, ...customKeys]));

  // Create synthesized FieldConfig for metadata fields
  const getSynthesizedField = (name: string): FieldConfig<any> | undefined => {
    const cf = metadataFieldMap.get(name);
    if (!cf) return undefined;

    let fieldType: string = cf.type;
    if (cf.type === "textarea") {
      fieldType = "text";
    }

    const fieldConfig: any = {
      type: fieldType,
      label: cf.label,
      placeholder: cf.placeholder,
      description: cf.description,
      required: cf.required,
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
  for (const cf of metadata) {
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
