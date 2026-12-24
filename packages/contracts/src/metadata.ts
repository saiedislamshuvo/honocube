/**
 * Runtime custom-field contracts and the pure value validator.
 * The store factory lives in `@honocube/api`.
 */

import type { PluginTenantScope } from "./plugin-tenant.js";

export type MetadataFieldType =
  | "text"
  | "number"
  | "date"
  | "boolean"
  | "select"
  | "textarea";

export interface MetadataFieldDefinition {
  id: string;
  collection: string; // Target collection name, e.g. "orders", "customers"
  name: string; // Machine identifier, e.g. "warrantyMonths", "serialNumber"
  label: string; // Human label, e.g. "Warranty Months"
  type: MetadataFieldType;
  options?: string[]; // Allowed options for "select" type
  defaultValue?: any;
  placeholder?: string;
  description?: string;
  required?: boolean;
  position?: number;
  tenantId?: string;
}

export interface MetadataStore {
  // Every operation takes an explicit tenant scope (C4); a definition
  // owned by another tenant reads as absent and cannot be updated,
  // deleted, or applied to that tenant's writes.
  list(scope: PluginTenantScope, collection?: string): MetadataFieldDefinition[];
  get(id: string, scope: PluginTenantScope): MetadataFieldDefinition | undefined;
  create(definition: MetadataFieldDefinition, scope?: PluginTenantScope): MetadataFieldDefinition;
  update(
    id: string,
    updates: Partial<MetadataFieldDefinition>,
    scope: PluginTenantScope
  ): MetadataFieldDefinition | undefined;
  delete(id: string, scope: PluginTenantScope): boolean;
  clear(scope: PluginTenantScope): void;
}

/**
 * Validates a map of metadata field values against metadata field definitions.
 */
export function validateMetadata(
  definitions: MetadataFieldDefinition[],
  values: Record<string, any> = {}
): { valid: boolean; errors: Record<string, string> } {
  const errors: Record<string, string> = {};

  for (const def of definitions) {
    const val = values[def.name];

    // 1. Required check
    if (def.required) {
      if (val === undefined || val === null || val === "") {
        errors[def.name] = `${def.label} is required.`;
        continue;
      }
    }

    if (val === undefined || val === null || val === "") {
      continue;
    }

    // 2. Type checks
    switch (def.type) {
      case "number": {
        const num = Number(val);
        if (isNaN(num)) {
          errors[def.name] = `${def.label} must be a valid number.`;
        }
        break;
      }

      case "date": {
        const d = new Date(val);
        if (isNaN(d.getTime())) {
          errors[def.name] = `${def.label} must be a valid date.`;
        }
        break;
      }

      case "boolean": {
        if (typeof val !== "boolean" && val !== "true" && val !== "false" && val !== 0 && val !== 1) {
          errors[def.name] = `${def.label} must be a boolean.`;
        }
        break;
      }

      case "select": {
        if (def.options && def.options.length > 0) {
          const strVal = String(val);
          if (!def.options.includes(strVal)) {
            errors[def.name] = `${def.label} must be one of: ${def.options.join(", ")}.`;
          }
        }
        break;
      }

      default:
        break;
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}
