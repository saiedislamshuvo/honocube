/**
 * Dynamic custom objects: runtime-defined objects (a name, a label,
 * typed fields) plus records holding a JSON values object, validated
 * against the object's fields at write time. The second half of
 * `@honocube/metadata` — it reuses the metadata field types and
 * validators, so a custom-object field is a metadata field without a
 * resource.
 *
 * Tenancy is opt-in, exactly like metadata definitions. Without it
 * (single mode) objects are just objects — no tenant concepts
 * anywhere. With tenancy enabled an object is either shared (no
 * `tenantId`, operator-managed base shape every tenant sees) or one
 * tenant's own, and a tenant's effective objects are the shared set
 * overlaid with its own ({@link effectiveCustomObjects}): a tenant
 * object shadows the shared one with the same `name` for that tenant
 * only. Records are always the writing tenant's own in multi mode —
 * a shared object never means shared records.
 *
 * Records are deliberately not core reporting data: one JSON values
 * object per record in one generic table, equality filter + text
 * search + sort + pagination over that object's records, no joins,
 * no group-by. If an object needs joins or reporting, it should
 * become a real resource in code.
 */

import type {
  MetadataFieldDefinition,
  MetadataValues,
  MetadataValidationResult,
} from "./metadata.js";
import { decimalCompare, type DecimalInput } from "./decimal.js";
import {
  METADATA_FIELD_NAME_PATTERN,
  validateMetadataDefinition,
  validateMetadataValues,
} from "./metadata.js";

/**
 * One typed field of a custom object — a metadata field definition
 * without `resource`/`tenantId` (the object is the scope). The six
 * metadata types only; a `relation` type is a later design.
 */
export type CustomObjectField = Omit<
  MetadataFieldDefinition,
  "resource" | "tenantId"
>;

/**
 * A runtime-defined object. `name` is the machine identifier used in
 * routes (`/metadata/objects/:name/records`) and is immutable after
 * creation; fields may evolve (old records read with defaults,
 * writes validate against the current shape).
 *
 * `tenantId` is only meaningful when tenancy is enabled: absent =
 * shared object (operator-managed), present = that tenant's own,
 * shadowing a shared object with the same `name` for that tenant
 * only. In single-tenant deployments objects carry no `tenantId`
 * and there is no shared/own distinction. The tenant always comes
 * from resolved request context or trusted code — never a body.
 */
export interface CustomObjectDefinition {
  id: string;
  /** Owning tenant (tenancy-enabled deployments only); absent = shared. */
  tenantId?: string;
  /** Machine identifier, e.g. "projects", "support_tickets". Immutable. */
  name: string;
  /** Human label, e.g. "Project". */
  label: string;
  pluralLabel?: string;
  fields: CustomObjectField[];
  /** Epoch milliseconds (store-stamped). */
  createdAt?: number;
  /** Epoch milliseconds (store-stamped). */
  updatedAt?: number;
}

/** One custom-object record: a JSON values object, tenant-scoped. */
export interface CustomRecord {
  id: string;
  /** Owning tenant (tenancy-enabled deployments only). */
  tenantId?: string;
  objectName: string;
  values: MetadataValues;
  /** Epoch milliseconds. */
  createdAt: number;
  /** Epoch milliseconds. */
  updatedAt: number;
}

/** Object names are identifiers: they appear in routes and record rows. */
export const CUSTOM_OBJECT_NAME_PATTERN = METADATA_FIELD_NAME_PATTERN;

/** Field names that would collide with the record envelope. */
export const CUSTOM_OBJECT_RESERVED_FIELD_NAMES: readonly string[] = [
  "id",
  "tenantId",
  "objectName",
  "values",
  "createdAt",
  "updatedAt",
];

/**
 * Validates an object definition itself (before it is stored): name
 * an identifier, label present, fields an array of valid metadata
 * field definitions with unique, non-reserved names.
 */
export function validateCustomObjectDefinition(
  definition: Partial<CustomObjectDefinition>
): MetadataValidationResult {
  const errors: Record<string, string> = {};
  const def = definition ?? {};

  if (!def.name || typeof def.name !== "string") {
    errors.name = "name is required.";
  } else if (!CUSTOM_OBJECT_NAME_PATTERN.test(def.name)) {
    errors.name =
      "name must be an identifier (letters, digits, underscore; not starting with a digit).";
  } else if (def.name.length > 64) {
    errors.name = "name must be at most 64 characters.";
  }
  if (!def.label || typeof def.label !== "string" || !def.label.trim()) {
    errors.label = "label is required.";
  }
  if (
    def.pluralLabel !== undefined &&
    (typeof def.pluralLabel !== "string" || !def.pluralLabel.trim())
  ) {
    errors.pluralLabel = "pluralLabel must be a non-empty string when present.";
  }
  if (def.tenantId !== undefined) {
    if (typeof def.tenantId !== "string" || !def.tenantId.trim()) {
      errors.tenantId =
        "tenantId must be a non-empty string when present (omit it for a shared object).";
    } else if (def.tenantId === "__single__" || def.tenantId === "__system__") {
      errors.tenantId = "tenantId is a reserved scope id.";
    }
  }
  if (!Array.isArray(def.fields)) {
    errors.fields = "fields is required (an array of field definitions).";
  } else {
    if (def.fields.length > 100) {
      errors.fields = "an object may define at most 100 fields.";
    }
    const seen = new Set<string>();
    for (const field of def.fields) {
      const fieldName =
        field && typeof field === "object" ? (field as CustomObjectField).name : undefined;
      if (!fieldName || typeof fieldName !== "string") {
        errors.fields = "every field requires a name.";
        continue;
      }
      if (seen.has(fieldName)) {
        errors[`fields.${fieldName}`] = `duplicate field name "${fieldName}".`;
        continue;
      }
      seen.add(fieldName);
      if (CUSTOM_OBJECT_RESERVED_FIELD_NAMES.includes(fieldName)) {
        errors[`fields.${fieldName}`] =
          `"${fieldName}" is reserved by the record envelope and cannot be a field name.`;
        continue;
      }
      if (fieldName.length > 64) {
        errors[`fields.${fieldName}`] = "field name must be at most 64 characters.";
        continue;
      }
      // Reuse the metadata definition validator verbatim (the object
      // name stands in as the resource scope).
      const check = validateMetadataDefinition({
        ...(field as CustomObjectField),
        resource: def.name ?? "custom_object",
      });
      for (const [key, message] of Object.entries(check.errors)) {
        if (key !== "resource") errors[`fields.${fieldName}.${key}`] = message;
      }
    }
  }

  return { valid: Object.keys(errors).length === 0, errors };
}

/**
 * Validates record values against an object's fields: required
 * presence, per-type shape, select options, and no keys without a
 * field definition (unknown keys are rejected, never stored).
 */
export function validateCustomRecordValues(
  object: Pick<CustomObjectDefinition, "name" | "fields">,
  values: MetadataValues = {},
  options?: { partial?: boolean }
): MetadataValidationResult {
  return validateMetadataValues(
    object.fields.map((field) => ({ ...field, resource: object.name })),
    values,
    options
  );
}

/**
 * The effective objects for one tenant: shared overlaid with the
 * tenant's own — a tenant object shadows the shared object with the
 * same `name` for that tenant only. Ordered by name. In
 * single-tenant deployments there is no overlay.
 */
export function effectiveCustomObjects(
  shared: CustomObjectDefinition[],
  tenant: CustomObjectDefinition[]
): CustomObjectDefinition[] {
  const byName = new Map<string, CustomObjectDefinition>();
  for (const object of shared) byName.set(object.name, object);
  for (const object of tenant) byName.set(object.name, object);
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Record list query — phase 1 scope, deliberately: equality filter
 * per field, case-insensitive text search over text/textarea/select
 * values, sort by one field (or `id`/`createdAt`/`updatedAt`),
 * offset pagination. Anything outside this (unknown filter/sort
 * field, bad limit/order) fails loud with
 * {@link CustomObjectQueryError} — never silently ignored.
 */
export interface CustomRecordQuery {
  /** Equality per field name; values coerce by field type. */
  filter?: Record<string, unknown>;
  /** Case-insensitive substring over text/textarea/select values. */
  search?: string;
  /** Field name, or "id" | "createdAt" | "updatedAt". Default createdAt. */
  sort?: string;
  order?: "asc" | "desc";
  /** 1..500, default 50. */
  limit?: number;
  /** >= 0, default 0. */
  offset?: number;
}

export interface CustomRecordPage {
  data: CustomRecord[];
  total: number;
  limit: number;
  offset: number;
}

/** Typed query failure (HTTP 400 shape) — the query is not supported as asked. */
export class CustomObjectQueryError extends Error {
  readonly status = 400;
  readonly code = "CUSTOM_OBJECT_QUERY";
  constructor(message: string) {
    super(message);
    this.name = "CustomObjectQueryError";
  }
}

export function isCustomObjectQueryError(
  error: unknown
): error is CustomObjectQueryError {
  return (
    error instanceof CustomObjectQueryError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "CUSTOM_OBJECT_QUERY")
  );
}

const SORTABLE_ENVELOPE = ["id", "createdAt", "updatedAt"] as const;

function equalityMatches(
  field: CustomObjectField,
  stored: unknown,
  wanted: unknown
): boolean {
  if (stored === undefined || stored === null) {
    return wanted === null || wanted === undefined || wanted === "";
  }
  switch (field.type) {
    case "number":
      return Number(stored) === Number(wanted);
    case "decimal":
      try {
        return decimalCompare(stored as DecimalInput, wanted as DecimalInput) === 0;
      } catch {
        return false;
      }
    case "boolean": {
      const normalize = (v: unknown) =>
        v === true || v === "true" || v === 1 ? true
        : v === false || v === "false" || v === 0 ? false
        : undefined;
      const a = normalize(stored);
      const b = normalize(wanted);
      return a !== undefined && a === b;
    }
    default:
      return String(stored) === String(wanted);
  }
}

function compareValues(
  field: CustomObjectField | undefined,
  a: unknown,
  b: unknown
): number {
  // Missing values sort last in both directions (handled by caller
  // sign flip only on present values).
  if (field?.type === "number") return Number(a) - Number(b);
  if (field?.type === "decimal") {
    try { return decimalCompare(a as DecimalInput, b as DecimalInput); } catch { return 0; }
  }
  if (field?.type === "boolean") return Number(a === true || a === "true") - Number(b === true || b === "true");
  if (field?.type === "date") return new Date(a as string).getTime() - new Date(b as string).getTime();
  return String(a).localeCompare(String(b));
}

/**
 * Applies a {@link CustomRecordQuery} to one object's records (the
 * caller scopes by tenant + object first — the tenant/object index
 * is the access path; this is the portable, dialect-identical query
 * semantics over that bounded set). Throws
 * {@link CustomObjectQueryError} on anything unsupported.
 */
export function applyCustomRecordQuery(
  object: Pick<CustomObjectDefinition, "name" | "fields">,
  records: CustomRecord[],
  query: CustomRecordQuery = {}
): CustomRecordPage {
  const fieldsByName = new Map(object.fields.map((f) => [f.name, f]));
  const limit = query.limit ?? 50;
  const offset = query.offset ?? 0;
  const order = query.order ?? "asc";
  const sort = query.sort ?? "createdAt";

  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    throw new CustomObjectQueryError("limit must be an integer between 1 and 500.");
  }
  if (!Number.isInteger(offset) || offset < 0) {
    throw new CustomObjectQueryError("offset must be a non-negative integer.");
  }
  if (order !== "asc" && order !== "desc") {
    throw new CustomObjectQueryError('order must be "asc" or "desc".');
  }
  const sortField = fieldsByName.get(sort);
  if (!sortField && !(SORTABLE_ENVELOPE as readonly string[]).includes(sort)) {
    throw new CustomObjectQueryError(
      `Cannot sort object "${object.name}" by "${sort}": not a field of the object ` +
        `(fields: ${object.fields.map((f) => f.name).join(", ") || "none"}; ` +
        "envelope: id, createdAt, updatedAt)."
    );
  }
  const filter = query.filter ?? {};
  for (const key of Object.keys(filter)) {
    if (!fieldsByName.has(key)) {
      throw new CustomObjectQueryError(
        `Cannot filter object "${object.name}" by "${key}": not a field of the object. ` +
          "Unknown filters are rejected, never ignored."
      );
    }
  }
  if (query.search !== undefined && typeof query.search !== "string") {
    throw new CustomObjectQueryError("search must be a string.");
  }

  let matched = records.filter((record) =>
    Object.entries(filter).every(([key, wanted]) =>
      equalityMatches(fieldsByName.get(key)!, record.values[key], wanted)
    )
  );
  const needle = query.search?.trim().toLowerCase();
  if (needle) {
    const searchable = object.fields.filter((f) =>
      ["text", "textarea", "select"].includes(f.type)
    );
    matched = matched.filter((record) =>
      searchable.some((field) => {
        const value = record.values[field.name];
        return (
          typeof value === "string" && value.toLowerCase().includes(needle)
        );
      })
    );
  }

  const direction = order === "desc" ? -1 : 1;
  const sorted = [...matched].sort((a, b) => {
    const av = sortField ? a.values[sort] : (a as any)[sort];
    const bv = sortField ? b.values[sort] : (b as any)[sort];
    const aMissing = av === undefined || av === null || av === "";
    const bMissing = bv === undefined || bv === null || bv === "";
    if (aMissing && bMissing) return a.id.localeCompare(b.id);
    if (aMissing) return 1;
    if (bMissing) return -1;
    const compared = compareValues(sortField, av, bv);
    return compared !== 0 ? compared * direction : a.id.localeCompare(b.id);
  });

  return {
    data: sorted.slice(offset, offset + limit),
    total: sorted.length,
    limit,
    offset,
  };
}
