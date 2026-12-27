import type { FieldConfig, SelectOption } from "../form/field-types.js";
import { formatMoney, formatDecimal } from "@honocube/contracts";

/**
 * Converts a snake_case or camelCase identifier into a Title Case human-readable label.
 * E.g. "customer_name" -> "Customer Name", "dueDate" -> "Due Date"
 */
export function toHumanLabel(str: string): string {
  return str
    .replace(/[_-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(" ")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

/**
 * Formats byte size into human-readable representation (e.g. 1.2 MB).
 */
export function formatFileSize(bytes?: number): string {
  if (bytes === undefined || bytes === null || Number.isNaN(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Shifts a decimal string by `places` powers of ten, exactly (string
 * arithmetic, never float): shiftDecimal("4800000", -2) -> "48000.00".
 * Non-decimal input is returned unchanged.
 */
export function shiftDecimal(value: string, places: number): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match || places === 0) return value;
  const sign = match[1];
  const digits = match[2] + (match[3] ?? "");
  const scale = (match[3] ?? "").length - places;
  let intPart: string;
  let fracPart: string;
  if (scale <= 0) {
    intPart = digits + "0".repeat(-scale);
    fracPart = "";
  } else if (scale >= digits.length) {
    intPart = "0";
    fracPart = "0".repeat(scale - digits.length) + digits;
  } else {
    intPart = digits.slice(0, digits.length - scale);
    fracPart = digits.slice(digits.length - scale);
  }
  intPart = intPart.replace(/^0+(?=\d)/, "");
  return sign + intPart + (fracPart ? `.${fracPart}` : "");
}

function formatPercent(
  value: unknown,
  scale: "points" | "fraction" | undefined,
  decimals?: number
): string {
  const raw = String(value).trim();
  if (!/^-?\d+(\.\d+)?$/.test(raw)) return String(value);
  const points = scale === "fraction" ? shiftDecimal(raw, 2) : raw;
  try {
    return `${formatDecimal(points, { scale: decimals })}%`;
  } catch {
    return `${points}%`;
  }
}

/** The select option matching a stored value, if the field declares one. */
export function selectOptionOf(
  field: FieldConfig<any> | undefined,
  value: unknown
): SelectOption<any> | undefined {
  if (!field || field.type !== "select" || !Array.isArray(field.options)) {
    return undefined;
  }
  for (const opt of field.options) {
    if (opt && typeof opt === "object") {
      if (String((opt as SelectOption<any>).value) === String(value)) {
        return opt as SelectOption<any>;
      }
    } else if (String(opt) === String(value)) {
      return { label: String(opt), value: opt };
    }
  }
  return undefined;
}

/**
 * Formats a raw value into a human-readable display string based on field metadata.
 *
 * Money is exact: `decimal` values format from their string form, and
 * integer minor units (`minorUnits: 2` on a currency/number field,
 * e.g. amountCents) shift by string arithmetic before formatting —
 * a stored 4800000 renders "$48,000.00", never the raw cents.
 * Percent fields (`format: "percent"`) render "75%" from 75 points
 * (or 0.75 with `percentScale: "fraction"`). Relation values render
 * as their raw id here; views resolve labels through
 * `useRelationLabels` and pass them in (see table columns).
 */
export function formatCellValue(value: unknown, field?: FieldConfig<any>): string {
  if (value === null || value === undefined || value === "") return "—";

  if (!field) {
    if (typeof value === "object") return JSON.stringify(value);
    return String(value);
  }

  switch (field.type) {
    case "currency": {
      if (field.format === "percent") {
        return formatPercent(value, field.percentScale, field.precision);
      }
      const minorUnits = field.minorUnits ?? 0;
      const shifted = shiftDecimal(String(value).trim(), -minorUnits);
      if (!/^-?\d+(\.\d+)?$/.test(shifted)) return String(value);
      return formatMoney(shifted, field.currencyCode || "USD", {
        decimals: Math.max(minorUnits, 2),
      });
    }
    case "decimal": {
      if (field.format === "percent") {
        return formatPercent(value, field.percentScale, field.scale);
      }
      try {
        return field.currencyCode
          ? formatMoney(String(value), field.currencyCode, { decimals: field.scale })
          : formatDecimal(String(value), { scale: field.scale });
      } catch {
        return String(value);
      }
    }
    case "number": {
      if (field.format === "percent") {
        return formatPercent(value, field.percentScale, field.precision);
      }
      if (field.format === "currency" || field.currencyCode) {
        return formatCellValue(value, { ...field, type: "currency" } as any);
      }
      const shifted = shiftDecimal(String(value).trim(), -(field.minorUnits ?? 0));
      try {
        return formatDecimal(shifted, {
          scale: field.precision ?? field.minorUnits,
        });
      } catch {
        const num = Number(shifted);
        if (Number.isNaN(num)) return String(value);
        return new Intl.NumberFormat().format(num);
      }
    }
    case "boolean":
      return value ? "Yes" : "No";
    case "date": {
      const d = value instanceof Date ? value : new Date(String(value));
      if (Number.isNaN(d.getTime())) return String(value);
      return d.toLocaleDateString();
    }
    case "datetime": {
      const d = value instanceof Date ? value : new Date(String(value));
      if (Number.isNaN(d.getTime())) return String(value);
      return d.toLocaleString();
    }
    case "select": {
      const option = selectOptionOf(field, value);
      return option ? option.label : String(value);
    }
    case "tags": {
      if (Array.isArray(value)) return value.map(String).join(", ") || "—";
      return String(value);
    }
    case "daterange": {
      if (value && typeof value === "object") {
        const range = value as { from?: unknown; to?: unknown };
        const from = range.from ? formatCellValue(range.from, { type: "date" } as any) : "";
        const to = range.to ? formatCellValue(range.to, { type: "date" } as any) : "";
        return [from, to].filter(Boolean).join(" – ") || "—";
      }
      return String(value);
    }
    default:
      if (typeof value === "object") {
        if (Array.isArray(value)) return `[${value.length} items]`;
        // A relation value that arrived expanded ({id, name, …})
        // displays its label, not JSON.
        const record = value as Record<string, unknown>;
        const label = record.name ?? record.title ?? record.label;
        if (label !== undefined && label !== null) return String(label);
        return JSON.stringify(value);
      }
      return String(value);
  }
}
