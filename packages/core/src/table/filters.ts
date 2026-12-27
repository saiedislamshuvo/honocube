import type { FieldConfig } from "../form/field-types.js";
import type { CollectionFilterConfig, FilterOperator } from "../config/collection-types.js";

export type { FilterOperator };

/**
 * Filter operators the backend list parser accepts (`field__gte=…`,
 * no suffix = equality). The frontend mirrors that vocabulary so the
 * toolbar never invents an operator the server would 400 on.
 */
export const FILTER_OPERATORS: readonly FilterOperator[] = [
  "eq",
  "gt",
  "gte",
  "lt",
  "lte",
  "like",
];

export const FILTER_OPERATOR_LABELS: Record<FilterOperator, string> = {
  eq: "is",
  gt: "greater than",
  gte: "at least",
  lt: "less than",
  lte: "at most",
  like: "contains",
};

const COMPARISON: FilterOperator[] = ["eq", "gt", "gte", "lt", "lte"];

/**
 * Operators offered for a field: explicit config wins
 * (`filter.operators` per-field map, or one list for all fields),
 * otherwise a type-based default — comparisons for ordered types,
 * equality (+ contains for text) for the rest.
 */
export function filterOperatorsFor(
  fieldKey: string,
  field: FieldConfig<any> | undefined,
  config?: CollectionFilterConfig
): FilterOperator[] {
  const configured = Array.isArray(config?.operators)
    ? config.operators
    : config?.operators?.[fieldKey];
  if (configured && configured.length > 0) {
    return configured.filter((op) => FILTER_OPERATORS.includes(op));
  }
  switch (field?.type) {
    case "number":
    case "currency":
    case "decimal":
    case "date":
    case "datetime":
      return [...COMPARISON];
    case "text":
    case "textarea":
    case "slug":
    case "series":
      return ["eq", "like"];
    default:
      return ["eq"];
  }
}

/** Wire key for a filter: bare field for equality, `field__op` else. */
export function filterKey(fieldKey: string, operator: FilterOperator): string {
  return operator === "eq" ? fieldKey : `${fieldKey}__${operator}`;
}

/** Splits a wire filter key back into field + operator. */
export function parseFilterKey(key: string): {
  field: string;
  operator: FilterOperator;
} {
  const match = /^(.+)__(gte|lte|gt|lt|like)$/.exec(key);
  if (match) return { field: match[1]!, operator: match[2] as FilterOperator };
  return { field: key, operator: "eq" };
}
