/**
 * Decimal money/quantity values (Saied, 2026-12-27): exact,
 * string-backed decimals — never binary floats. A `DecimalString`
 * is a normalized plain decimal (`-1234.50` keeps its scale only
 * when a scale is requested; the canonical form strips trailing
 * zeros: `1234.5`). Arithmetic is BigInt-scaled, so
 * `0.1 + 0.2 === "0.3"` and large amounts keep every digit.
 *
 * Database mapping (developer-owned tables, Better Auth pattern):
 * PostgreSQL `numeric(precision, scale)`, MySQL
 * `decimal(precision, scale)`, SQLite `text` (SQLite has no exact
 * decimal type; store the string, never REAL). Drizzle returns
 * numeric/decimal columns as strings already — this type is that
 * string, branded so a float cannot slip in unnoticed.
 */

declare const decimalBrand: unique symbol;

/** A normalized exact decimal string, e.g. `"1234.5"`, `"-0.07"`, `"42"`. */
export type DecimalString = string & { readonly [decimalBrand]: true };

export type DecimalInput = DecimalString | string | number | bigint;

const DECIMAL_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

export function isDecimalString(value: unknown): value is DecimalString {
  return typeof value === "string" && DECIMAL_RE.test(value.trim()) && normalizeDecimal(value) === value;
}

interface Parts { negative: boolean; digits: bigint; scale: number }

function toParts(value: DecimalInput): Parts {
  let raw: string;
  if (typeof value === "bigint") raw = value.toString();
  else if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`Invalid decimal: ${value}`);
    raw = String(value);
  } else if (typeof value === "string") raw = value.trim();
  else throw new Error(`Invalid decimal: ${JSON.stringify(value)}`);
  if (!DECIMAL_RE.test(raw)) throw new Error(`Invalid decimal: ${JSON.stringify(value)}`);

  let negative = false;
  if (raw.startsWith("+")) raw = raw.slice(1);
  else if (raw.startsWith("-")) { negative = true; raw = raw.slice(1); }

  let exponent = 0;
  const eAt = raw.search(/[eE]/);
  if (eAt >= 0) {
    exponent = parseInt(raw.slice(eAt + 1), 10);
    raw = raw.slice(0, eAt);
  }
  const [intPart = "", fracPart = ""] = raw.split(".");
  let digitsText = (intPart + fracPart).replace(/^0+(?=\d)/, "");
  let scale = fracPart.length - exponent;
  if (scale < 0) {
    digitsText += "0".repeat(-scale);
    scale = 0;
  }
  const digits = BigInt(digitsText || "0");
  if (digits === 0n) return { negative: false, digits: 0n, scale: 0 };
  return { negative, digits, scale };
}

function fromParts({ negative, digits, scale }: Parts, fixedScale?: number): DecimalString {
  let d = digits;
  let s = scale;
  if (fixedScale !== undefined) {
    if (s < fixedScale) { d *= 10n ** BigInt(fixedScale - s); s = fixedScale; }
    else if (s > fixedScale) {
      const divisor = 10n ** BigInt(s - fixedScale);
      const quotient = d / divisor;
      const remainder = d % divisor;
      // Round half away from zero (money convention).
      d = remainder * 2n >= divisor ? quotient + 1n : quotient;
      s = fixedScale;
    }
  } else {
    while (s > 0 && d % 10n === 0n) { d /= 10n; s--; }
  }
  if (d === 0n) {
    return (fixedScale && fixedScale > 0 ? `0.${"0".repeat(fixedScale)}` : "0") as DecimalString;
  }
  const text = d.toString().padStart(s + 1, "0");
  const intPart = s === 0 ? text : text.slice(0, -s);
  const fracPart = s === 0 ? "" : text.slice(-s);
  return `${negative ? "-" : ""}${intPart}${fracPart ? `.${fracPart}` : ""}` as DecimalString;
}

/** Canonical exact form: `"001.500"` → `"1.5"`, `"1e3"` → `"1000"`, `"-0"` → `"0"`. */
export function normalizeDecimal(value: DecimalInput): DecimalString {
  return fromParts(toParts(value));
}

/** Parse + validate, optionally enforcing precision/scale (DB column shape). */
export function parseDecimal(
  value: DecimalInput,
  options?: { precision?: number; scale?: number }
): DecimalString {
  const parts = toParts(value);
  const normalized = fromParts(parts);
  if (options?.scale !== undefined && parts.scale > options.scale) {
    // Trailing zeros beyond scale are fine; real digits are not.
    const trimmed = fromParts(parts);
    const frac = trimmed.split(".")[1] ?? "";
    if (frac.length > options.scale) {
      throw new Error(`Decimal ${normalized} exceeds scale ${options.scale}.`);
    }
  }
  if (options?.precision !== undefined) {
    const digits = normalized.replace("-", "").replace(".", "").replace(/^0+/, "");
    if (digits.length > options.precision) {
      throw new Error(`Decimal ${normalized} exceeds precision ${options.precision}.`);
    }
  }
  return normalized;
}

/** Round to `scale` fraction digits, half away from zero, keeping trailing zeros. */
export function roundDecimal(value: DecimalInput, scale: number): DecimalString {
  if (!Number.isInteger(scale) || scale < 0) throw new Error(`Invalid decimal scale: ${scale}`);
  return fromParts(toParts(value), scale);
}

function aligned(a: DecimalInput, b: DecimalInput): [bigint, bigint, number] {
  const pa = toParts(a);
  const pb = toParts(b);
  const scale = Math.max(pa.scale, pb.scale);
  const va = (pa.negative ? -pa.digits : pa.digits) * 10n ** BigInt(scale - pa.scale);
  const vb = (pb.negative ? -pb.digits : pb.digits) * 10n ** BigInt(scale - pb.scale);
  return [va, vb, scale];
}

function signed(value: bigint, scale: number): DecimalString {
  return fromParts({ negative: value < 0n, digits: value < 0n ? -value : value, scale });
}

export function decimalAdd(a: DecimalInput, b: DecimalInput): DecimalString {
  const [va, vb, scale] = aligned(a, b);
  return signed(va + vb, scale);
}

export function decimalSub(a: DecimalInput, b: DecimalInput): DecimalString {
  const [va, vb, scale] = aligned(a, b);
  return signed(va - vb, scale);
}

export function decimalMul(a: DecimalInput, b: DecimalInput): DecimalString {
  const pa = toParts(a);
  const pb = toParts(b);
  return fromParts({
    negative: pa.negative !== pb.negative,
    digits: pa.digits * pb.digits,
    scale: pa.scale + pb.scale,
  });
}

/**
 * Exact division rounded to `scale` fraction digits (default 10,
 * the exchange-rate column scale), half away from zero.
 */
export function decimalDiv(a: DecimalInput, b: DecimalInput, scale = 10): DecimalString {
  const pa = toParts(a);
  const pb = toParts(b);
  if (pb.digits === 0n) throw new Error("Decimal division by zero.");
  // value = pa.digits/pb.digits × 10^(pb.scale-pa.scale); want ×10^scale.
  const shift = pb.scale - pa.scale + scale;
  let numerator = pa.digits;
  let denominator = pb.digits;
  if (shift >= 0) numerator *= 10n ** BigInt(shift);
  else denominator *= 10n ** BigInt(-shift);
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient;
  return fromParts({ negative: pa.negative !== pb.negative, digits: rounded, scale });
}

export function decimalCompare(a: DecimalInput, b: DecimalInput): -1 | 0 | 1 {
  const [va, vb] = aligned(a, b);
  return va < vb ? -1 : va > vb ? 1 : 0;
}

export function decimalSum(values: Iterable<DecimalInput>): DecimalString {
  let total: DecimalString = "0" as DecimalString;
  for (const value of values) total = decimalAdd(total, value);
  return total;
}

/** Grouped display without going through a float: `"1234567.5"` → `"1,234,567.5"`. */
export function formatDecimal(
  value: DecimalInput,
  options?: { scale?: number; thousandsSeparator?: string; decimalSeparator?: string }
): string {
  const text = options?.scale !== undefined
    ? roundDecimal(value, options.scale)
    : normalizeDecimal(value);
  const negative = text.startsWith("-");
  const [intPart = "0", fracPart] = (negative ? text.slice(1) : text).split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, options?.thousandsSeparator ?? ",");
  return `${negative ? "-" : ""}${grouped}${fracPart ? `${options?.decimalSeparator ?? "."}${fracPart}` : ""}`;
}
