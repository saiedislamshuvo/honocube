/**
 * Metadata contracts: typed field definitions scoped to a resource
 * (shared — the same for all tenants), the tenant-scoped values
 * stored per record, and the pure validators.
 *
 * Metadata is the one name for what used to be "custom fields" (clean
 * break, pre-stable — see the metadata guide's migration note). A
 * developer enables it per resource (`metadata: true` on the resource
 * config) and passes explicit stores to `@honocube/metadata`; the
 * kernel imposes no schema and owns no table.
 *
 * Values are deliberately not core reporting data: they live in a
 * per-resource `<resource>_metadatas` table as one JSON values object
 * per record, validated against the definitions at write time. If a
 * value needs filtering, joining, or reporting, it belongs in a real
 * column on the resource table, not in metadata.
 */

export type MetadataFieldType =
  | "text"
  | "number"
  | "date"
  | "boolean"
  | "select"
  | "textarea";

export const METADATA_FIELD_TYPES: readonly MetadataFieldType[] = [
  "text",
  "number",
  "date",
  "boolean",
  "select",
  "textarea",
];

/**
 * One typed metadata field definition, scoped to a resource (the
 * `name` of a resource config). Definitions are shared: registered
 * in code or through the plugin routes, the same for all tenants —
 * there is no per-tenant definition. Values are tenant-scoped and
 * fail closed.
 */
export interface MetadataFieldDefinition {
  id: string;
  /** Target resource name, e.g. "purchase_orders". */
  resource: string;
  /** Machine identifier, e.g. "warrantyMonths", "serialNumber". */
  name: string;
  /** Human label, e.g. "Warranty Months". */
  label: string;
  type: MetadataFieldType;
  /** Allowed options for the "select" type (required there). */
  options?: string[];
  defaultValue?: unknown;
  placeholder?: string;
  description?: string;
  required?: boolean;
  position?: number;
}

/** The values object stored for one record, keyed by field name. */
export type MetadataValues = Record<string, unknown>;

/** One record's stored metadata row (per-resource metadatas table). */
export interface MetadataRecord {
  resource: string;
  /** The owning record's id, stringified (numeric ids included). */
  recordId: string;
  tenantId?: string;
  values: MetadataValues;
  /** Epoch milliseconds. */
  createdAt: number;
  /** Epoch milliseconds. */
  updatedAt: number;
}

export interface MetadataValidationResult {
  valid: boolean;
  errors: Record<string, string>;
}

/** Typed validation failure (HTTP 422 shape) for metadata writes. */
export class MetadataValidationError extends Error {
  readonly status = 422;
  readonly code = "METADATA_VALIDATION";
  readonly errors: Record<string, string>;
  constructor(errors: Record<string, string>) {
    super(
      `Metadata validation failed: ${Object.entries(errors)
        .map(([field, message]) => `${field}: ${message}`)
        .join("; ")}`
    );
    this.name = "MetadataValidationError";
    this.errors = errors;
  }
}

export function isMetadataValidationError(
  error: unknown
): error is MetadataValidationError {
  return (
    error instanceof MetadataValidationError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "METADATA_VALIDATION")
  );
}

/** Field names are identifiers: they become keys of the values object. */
export const METADATA_FIELD_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;

/**
 * Validates a field definition itself (before it is stored): resource
 * and label present, name an identifier, type known, select options
 * present/unique, and a default value that satisfies its own type.
 */
export function validateMetadataDefinition(
  definition: Partial<MetadataFieldDefinition>
): MetadataValidationResult {
  const errors: Record<string, string> = {};
  const def = definition ?? {};

  if (!def.resource || typeof def.resource !== "string" || !def.resource.trim()) {
    errors.resource = "resource is required.";
  }
  if (!def.name || typeof def.name !== "string") {
    errors.name = "name is required.";
  } else if (!METADATA_FIELD_NAME_PATTERN.test(def.name)) {
    errors.name =
      "name must be an identifier (letters, digits, underscore; not starting with a digit).";
  }
  if (!def.label || typeof def.label !== "string" || !def.label.trim()) {
    errors.label = "label is required.";
  }
  if (!def.type || !METADATA_FIELD_TYPES.includes(def.type)) {
    errors.type = `type must be one of: ${METADATA_FIELD_TYPES.join(", ")}.`;
  }
  if (def.type === "select") {
    if (!Array.isArray(def.options) || def.options.length === 0) {
      errors.options = "select fields require a non-empty options list.";
    } else if (def.options.some((o) => typeof o !== "string" || o === "")) {
      errors.options = "options must be non-empty strings.";
    } else if (new Set(def.options).size !== def.options.length) {
      errors.options = "options must be unique.";
    }
  } else if (def.options !== undefined && def.type) {
    errors.options = "options are only allowed for select fields.";
  }
  if (
    def.position !== undefined &&
    (typeof def.position !== "number" || !Number.isFinite(def.position))
  ) {
    errors.position = "position must be a finite number.";
  }
  // The default must satisfy the field's own type/options, or every
  // record that relies on it would store an invalid value.
  if (
    def.defaultValue !== undefined &&
    def.name &&
    def.type &&
    METADATA_FIELD_TYPES.includes(def.type) &&
    !errors.options
  ) {
    const check = validateMetadataValues(
      [{ ...(def as MetadataFieldDefinition), required: false }],
      { [def.name]: def.defaultValue }
    );
    if (!check.valid) {
      errors.defaultValue = check.errors[def.name] ?? "defaultValue is invalid.";
    }
  }

  return { valid: Object.keys(errors).length === 0, errors };
}

/**
 * Validates a values object against field definitions: required
 * presence, per-type shape, select options, and — by default — no
 * keys without a definition (an unknown key is a typo or an undefined field;
 * storing it would bypass validation).
 * `partial: true` skips required checks for patch-style writes.
 */
export function validateMetadataValues(
  definitions: MetadataFieldDefinition[],
  values: MetadataValues = {},
  options?: { partial?: boolean; allowUnknown?: boolean }
): MetadataValidationResult {
  const errors: Record<string, string> = {};
  const vals = values ?? {};

  if (!options?.allowUnknown) {
    const known = new Set(definitions.map((d) => d.name));
    for (const key of Object.keys(vals)) {
      if (!known.has(key)) {
        errors[key] = `Unknown metadata field "${key}".`;
      }
    }
  }

  for (const def of definitions) {
    const val = vals[def.name];

    if (def.required && !options?.partial) {
      if (val === undefined || val === null || val === "") {
        // A default satisfies required: the effective value exists.
        if (def.defaultValue === undefined) {
          errors[def.name] = `${def.label} is required.`;
          continue;
        }
      }
    }

    if (val === undefined || val === null || val === "") {
      continue;
    }

    switch (def.type) {
      case "number": {
        if (typeof val === "boolean" || Number.isNaN(Number(val))) {
          errors[def.name] = `${def.label} must be a valid number.`;
        }
        break;
      }
      case "date": {
        const d = new Date(val as string);
        if (Number.isNaN(d.getTime())) {
          errors[def.name] = `${def.label} must be a valid date.`;
        }
        break;
      }
      case "boolean": {
        if (
          typeof val !== "boolean" &&
          val !== "true" &&
          val !== "false" &&
          val !== 0 &&
          val !== 1
        ) {
          errors[def.name] = `${def.label} must be a boolean.`;
        }
        break;
      }
      case "select": {
        if (def.options && def.options.length > 0) {
          if (!def.options.includes(String(val))) {
            errors[def.name] =
              `${def.label} must be one of: ${def.options.join(", ")}.`;
          }
        }
        break;
      }
      case "text":
      case "textarea": {
        if (typeof val !== "string") {
          errors[def.name] = `${def.label} must be text.`;
        }
        break;
      }
      default:
        break;
    }
  }

  return { valid: Object.keys(errors).length === 0, errors };
}

/**
 * The effective values for a record: stored values over definition
 * defaults. Only defined fields appear.
 */
export function effectiveMetadataValues(
  definitions: MetadataFieldDefinition[],
  stored: MetadataValues = {}
): MetadataValues {
  const values: MetadataValues = {};
  for (const def of definitions) {
    if (stored[def.name] !== undefined) values[def.name] = stored[def.name];
    else if (def.defaultValue !== undefined) values[def.name] = def.defaultValue;
  }
  return values;
}
