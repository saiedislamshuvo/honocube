import { ApiError } from "../utils/errors.js";
import { buildLikeCondition } from "../data/search/engine.js";
import { coerceForColumn } from "./column-values.js";
import { parseDecimal } from "@honocube/contracts";

/**
 * Fail-loud query filtering (Saied, 2026-12-27): an unknown filter
 * field, an unknown operator suffix, a field outside `filter.allow`,
 * or an empty filter value is a 400 — never a silently ignored
 * predicate that returns every row. A denied (hidden/FLAC) field is
 * 403, matching sort. List and aggregate share this one parser so
 * the two surfaces cannot drift.
 */

export const FILTER_OPERATORS = ["eq", "gt", "gte", "lt", "lte", "like"] as const;
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

export interface ParsedFilter {
  field: string;
  operator: FilterOperator;
  value: string;
}

export interface FilterParseOptions {
  resourceName: string;
  /** Column names that exist on the resource table. */
  columns: Record<string, unknown>;
  /** Query params owned by the endpoint itself (pagination, q, …). */
  reserved: ReadonlySet<string>;
  /** `filter.allow` — when non-empty, only these fields may filter. */
  allowedFilters?: readonly string[];
  /** Hidden/FLAC-denied fields: filtering them is 403, not 400. */
  deniedFields?: ReadonlySet<string>;
}

const OPERATOR_SUFFIX = /^(.+)__(gte|lte|gt|lt|like)$/;
const ANY_SUFFIX = /^(.+)__([A-Za-z]+)$/;

export function parseQueryFilters(
  queryParams: Record<string, string>,
  options: FilterParseOptions
): ParsedFilter[] {
  const { resourceName, columns, reserved, allowedFilters = [], deniedFields } = options;
  const filters: ParsedFilter[] = [];
  for (const [key, value] of Object.entries(queryParams)) {
    if (reserved.has(key)) continue;
    const match = key.match(OPERATOR_SUFFIX);
    let field = key;
    let operator: FilterOperator = "eq";
    if (match) {
      field = match[1]!;
      operator = match[2] as FilterOperator;
    } else {
      const bad = key.match(ANY_SUFFIX);
      // `field__suffix` where field exists but suffix is not an
      // operator is a typo'd operator, not a column named that.
      if (bad && !(key in columns) && bad[1]! in columns) {
        throw new ApiError(
          400,
          "INVALID_FILTER_OPERATOR",
          `Unknown filter operator '__${bad[2]}' on resource '${resourceName}'. Supported: ${FILTER_OPERATORS.filter((o) => o !== "eq").map((o) => `__${o}`).join(", ")}, or no suffix for equality.`,
          { param: key, operator: bad[2] }
        );
      }
    }
    if (deniedFields?.has(field)) {
      throw new ApiError(
        403,
        "FIELD_FORBIDDEN",
        `Field '${field}' is not readable on resource '${resourceName}'.`
      );
    }
    if (!(field in columns)) {
      throw new ApiError(
        400,
        "INVALID_FILTER",
        `Unknown filter field '${field}' on resource '${resourceName}'.`,
        { param: key, field }
      );
    }
    if (allowedFilters.length > 0 && !allowedFilters.includes(field)) {
      throw new ApiError(
        400,
        "INVALID_FILTER",
        `Field '${field}' is not filterable on resource '${resourceName}'. Filterable fields: ${allowedFilters.join(", ")}.`,
        { param: key, field }
      );
    }
    if (value === "" || value == null) {
      throw new ApiError(
        400,
        "INVALID_FILTER",
        `Filter '${key}' on resource '${resourceName}' has an empty value. Omit the parameter instead of sending it empty.`,
        { param: key, field }
      );
    }
    filters.push({ field, operator, value: String(value) });
  }
  return filters;
}

/** Builds the SQL conditions for parsed filters against live columns. */
export function filterConditions(
  filters: ParsedFilter[],
  cols: Record<string, any>,
  ops: any,
  sqlTag: any,
  dialect: "postgresql" | "mysql" | "sqlite"
): any[] {
  return filters.map(({ field, operator, value }) => {
    const col = cols[field];
    if (/Numeric|Decimal/i.test(String(col?.columnType ?? ""))) {
      try {
        return ops[operator === "like" ? "eq" : operator](col, parseDecimal(value));
      } catch {
        throw new ApiError(400, "INVALID_FILTER",
          `Filter '${field}' expects an exact decimal value, got '${value}'.`,
          { field, value });
      }
    }
    if (operator === "like") return buildLikeCondition(col, value, sqlTag, dialect);
    // Query-string values are strings; date/number/bigint/boolean/
    // decimal columns need their driver type (see column-values).
    return ops[operator](col, coerceForColumn(col, value));
  });
}

/** Validates `sort`/`order` fail-loud: unknown field or direction is 400. */
export function assertValidSort(
  queryParams: Record<string, string>,
  options: {
    resourceName: string;
    columns: Record<string, unknown>;
    deniedFields?: ReadonlySet<string>;
    /** Extra legal sort values (e.g. "relevance", metric aliases). */
    extraSortValues?: readonly string[];
  }
): void {
  const { resourceName, columns, deniedFields, extraSortValues = [] } = options;
  if (queryParams.order !== undefined) {
    const order = queryParams.order.toLowerCase();
    if (order !== "asc" && order !== "desc") {
      throw new ApiError(
        400,
        "INVALID_SORT",
        `Invalid 'order' on resource '${resourceName}': expected 'asc' or 'desc', got '${queryParams.order}'.`,
        { order: queryParams.order }
      );
    }
  }
  const sort = queryParams.sort;
  if (sort === undefined) return;
  if (sort === "") {
    throw new ApiError(400, "INVALID_SORT", `Empty 'sort' on resource '${resourceName}'. Omit it instead.`);
  }
  if (deniedFields?.has(sort)) {
    throw new ApiError(403, "FIELD_FORBIDDEN", `Field '${sort}' is not readable on resource '${resourceName}'.`);
  }
  if (!(sort in columns) && !extraSortValues.includes(sort)) {
    throw new ApiError(
      400,
      "INVALID_SORT",
      `Unknown sort field '${sort}' on resource '${resourceName}'.`,
      { sort }
    );
  }
}
