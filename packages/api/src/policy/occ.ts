import { ApiError } from "../utils/errors.js";

/**
 * Optimistic concurrency control primitives.
 *
 * These are the single copies of the OCC rules — header normalization,
 * version comparison, ETag shape and the two error envelopes — used by every
 * mutation path in the factory. Previously each of the six call sites carried
 * its own inline copy; keep the semantics here and nowhere else.
 */

const OCC_FAILED_MESSAGE =
  "Optimistic concurrency control failed. The record was modified by another transaction.";

/**
 * Strips the weak-validator prefix and surrounding quotes from an If-Match
 * header, leaving the bare version token.
 */
export function cleanIfMatchToken(raw: string): string {
  return raw.replace(/^W\//, "").replace(/^"/, "").replace(/"$/, "").trim();
}

/**
 * Parses an If-Match header against the record's current version, coercing to
 * a number when the record's version field is numeric.
 */
export function parseIfMatchToken(
  raw: string,
  currentVersion: unknown
): string | number {
  const cleaned = cleanIfMatchToken(raw);
  return typeof currentVersion === "number" && !isNaN(Number(cleaned))
    ? Number(cleaned)
    : cleaned;
}

/**
 * The one comparison rule: versions match when their string forms are equal.
 */
export function versionsMatch(
  currentVersion: unknown,
  expectedVersion: unknown
): boolean {
  return String(currentVersion) === String(expectedVersion);
}

/**
 * The ETag shape honocube emits for versioned records.
 */
export function buildVersionEtag(version: unknown): string {
  return `W/"${version}"`;
}

/**
 * True when an If-None-Match header matches the record's current version
 * (RFC 7232-style 304 semantics, accepting raw, quoted and weak forms).
 */
export function isNotModified(
  ifNoneMatch: string | undefined,
  currentVersion: unknown
): boolean {
  if (!ifNoneMatch) return false;
  const etag = buildVersionEtag(currentVersion);
  const cleanHeader = ifNoneMatch.replace(/^W\//, "").replace(/"/g, "").trim();
  return (
    cleanHeader === String(currentVersion) ||
    ifNoneMatch === etag ||
    ifNoneMatch === `"${currentVersion}"`
  );
}

/**
 * Throws 400 when an update under version control arrives without a version.
 * Returns the expected version otherwise.
 */
export function requireExpectedVersion(
  data: Record<string, any>,
  versionField: string
): any {
  const expectedVersion = data[versionField];
  if (expectedVersion === undefined) {
    throw new ApiError(
      400,
      "MISSING_VERSION",
      `Version control field '${versionField}' is required for update.`
    );
  }
  return expectedVersion;
}

/**
 * The value written into the version column on a successful update.
 */
export function nextVersionValue(expectedVersion: unknown): any {
  // A bigint version column reads back as a bigint (mode "bigint") or
  // as a string (JSON payloads, mode "string" drivers). `(expected) + 1`
  // on a string CONCATENATES — "2" became "21", silently corrupting
  // every later CAS comparison. Increment numerically, preserving the
  // representation the caller supplied and exactness beyond 2^53.
  if (typeof expectedVersion === "bigint") return expectedVersion + 1n;
  if (typeof expectedVersion === "string" && /^-?\d+$/.test(expectedVersion.trim())) {
    return (BigInt(expectedVersion.trim()) + 1n).toString();
  }
  return Number(expectedVersion) + 1;
}

/**
 * 412 envelope for a failed If-Match precondition (update and delete paths).
 * Versions only — error bodies never embed the record (C2): the caller may
 * not be authorized to read it, and hidden/FLAC fields must not leak
 * through an error envelope.
 */
const jsonVersion = (v: unknown): unknown =>
  typeof v === "bigint" ? v.toString() : v;

export function preconditionFailedError(
  currentVersion: unknown,
  expectedVersion: unknown
): ApiError {
  return new ApiError(
    412,
    "PRECONDITION_FAILED",
    "Record has been modified by another actor.",
    {
      currentVersion: jsonVersion(currentVersion),
      expectedVersion: jsonVersion(expectedVersion),
    }
  );
}

/**
 * 409 envelope for a lost optimistic-concurrency race. `details` is omitted
 * entirely when not provided (e.g. the bulk-import row failure).
 */
export function occFailedError(
  details?: {
    currentVersion?: unknown;
    expectedVersion?: unknown;
  },
  message: string = OCC_FAILED_MESSAGE
): ApiError {
  // Versions only, even if a caller passes more: records never ride in
  // error details (C2).
  const safeDetails = details
    ? {
        currentVersion: typeof details.currentVersion === "bigint" ? details.currentVersion.toString() : details.currentVersion,
        expectedVersion: typeof details.expectedVersion === "bigint" ? details.expectedVersion.toString() : details.expectedVersion,
      }
    : undefined;
  return new ApiError(409, "OCC_FAILED", message, safeDetails);
}
