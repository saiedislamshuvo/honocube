/**
 * Column-aware value shaping (dialect conformance).
 *
 * Drizzle columns declare how values cross the driver boundary:
 * `dataType: "date"` columns (PostgreSQL `timestamp` date-mode, MySQL
 * `datetime`/`timestamp` date-mode, SQLite integer `timestamp` mode)
 * expect a `Date` — their `mapToDriverValue` calls `value.toISOString()`
 * / `value.getTime()` and throws on a string. String-mode timestamp
 * columns and plain text columns expect an ISO string and store a
 * `Date` object as garbage (or reject it). Every value the kernel
 * generates itself — timestamp stamps, soft-delete stamps, aggregate
 * timeframe bounds, list/aggregate filter values, cursor keyset
 * values — must therefore be shaped by the target column, never by a
 * one-size `new Date().toISOString()`.
 */

export function isDateColumn(column: any): boolean {
  return column?.dataType === "date";
}

/** The stamp value for `column` at `when` (default: now). */
export function stampForColumn(column: any, when: Date = new Date()): Date | string {
  return isDateColumn(column) ? when : when.toISOString();
}

/**
 * Shapes an externally supplied value (query-string filter, cursor
 * payload, aggregate bound) for comparison against `column`:
 * ISO strings become `Date`s for date columns, `Date`s become ISO
 * strings for string columns, numeric strings become numbers/bigints
 * for numeric columns, and "true"/"false" become booleans. Values
 * that do not parse are passed through unchanged so the database —
 * not a guess — reports the error.
 */
export function coerceForColumn(column: any, value: any): any {
  if (value === null || value === undefined || !column) return value;
  const dataType = column.dataType;
  if (dataType === "date") {
    if (value instanceof Date) return value;
    if (typeof value === "string" || typeof value === "number") {
      const parsed = new Date(value);
      return Number.isNaN(parsed.getTime()) ? value : parsed;
    }
    return value;
  }
  if (dataType === "string") {
    return value instanceof Date ? value.toISOString() : value;
  }
  if (dataType === "number" && typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : value;
  }
  if (dataType === "bigint") {
    if (typeof value === "bigint") return value;
    if (typeof value === "number" && Number.isInteger(value)) return BigInt(value);
    if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
      try { return BigInt(value.trim()); } catch { return value; }
    }
    return value;
  }
  if (dataType === "boolean" && typeof value === "string") {
    if (value === "true") return true;
    if (value === "false") return false;
  }
  return value;
}

/** Normalizes a decimal string/number/bigint for exact comparison. */
function normalizeDecimal(value: unknown): string | null {
  let raw: string;
  if (typeof value === "bigint") raw = value.toString();
  else if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    raw = String(value);
  } else if (typeof value === "string") raw = value.trim();
  else return null;
  const match = raw.match(/^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/);
  if (!match || (match[2] === "" && !match[3])) return null;
  const sign = match[1] === "-" ? "-" : "";
  let intPart = (match[2] ?? "").replace(/^0+(?=\d)/, "");
  let fracPart = (match[3] ?? "").replace(/0+$/, "");
  const exp = match[4] ? parseInt(match[4], 10) : 0;
  if (exp !== 0) {
    // Expand exponent form into plain digits so "1e3" equals "1000.00".
    const digits = (intPart + fracPart).replace(/^0+/, "") || "0";
    const point = intPart.length + exp;
    if (point <= 0) {
      intPart = "0";
      fracPart = ("0".repeat(-point) + digits).replace(/0+$/, "");
    } else if (point >= digits.length) {
      intPart = digits + "0".repeat(point - digits.length);
      fracPart = "";
    } else {
      intPart = digits.slice(0, point);
      fracPart = digits.slice(point).replace(/0+$/, "");
    }
  }
  if (/^0*$/.test(intPart) && fracPart === "") return "0";
  return `${sign}${intPart || "0"}${fracPart ? `.${fracPart}` : ""}`;
}

function toTime(value: unknown): number | null {
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isNaN(t) ? null : t;
  }
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}([T ]|$)/.test(value)) {
    const t = Date.parse(value);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

/**
 * Type-aware equality for import unchanged-detection: the stored row
 * and the import payload routinely disagree on representation without
 * disagreeing on value — a `Date` vs its ISO string, a decimal column
 * read back as "1.50" vs payload 1.5, a bigint column read as
 * "9007199254740993" vs a payload string. Strict `===` reported every
 * such row as changed and rewrote it (bumping version/timestamps).
 * Plain values keep strict semantics; only date/decimal/bigint
 * representations are bridged, and decimal comparison is exact
 * (never through `Number`, which would equate distinct big values).
 */
export function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) return false;
  const timeA = toTime(a);
  const timeB = toTime(b);
  if (timeA !== null || timeB !== null) {
    return timeA !== null && timeB !== null && timeA === timeB;
  }
  const decA = normalizeDecimal(a);
  const decB = normalizeDecimal(b);
  if (decA !== null && decB !== null &&
      (typeof a !== "string" || typeof b !== "string" || /^-?\d+\.\d+$/.test(String(a).trim()) || /^-?\d+\.\d+$/.test(String(b).trim()))) {
    return decA === decB;
  }
  if (typeof a === "bigint" || typeof b === "bigint") {
    return decA !== null && decA === decB;
  }
  return false;
}
