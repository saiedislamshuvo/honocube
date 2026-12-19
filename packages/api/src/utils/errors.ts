import { ApiErrorStatus, StandardSchemaV1 } from "../types.js";
import type { ErrorEnvelope } from "@honocube/contracts";

export type { ErrorEnvelope } from "@honocube/contracts";

export class ApiError extends Error {
  constructor(
    public status: ApiErrorStatus,
    public code: string,
    message: string,
    public details?: any,
    public headers?: Record<string, string>
  ) {
    super(message);
    this.name = "ApiError";
  }

  static badRequest(message = "Bad Request", details?: any) {
    return new ApiError(400, "BAD_REQUEST", message, details);
  }

  static notFound(message = "Not Found") {
    return new ApiError(404, "NOT_FOUND", message);
  }

  static forbidden(message = "Forbidden") {
    return new ApiError(403, "FORBIDDEN", message);
  }

  static locked(message = "Resource is locked", headers?: Record<string, string>) {
    return new ApiError(409, "IDEMPOTENCY_KEY_LOCKED", message, undefined, headers);
  }

  static unprocessableEntity(message = "Unprocessable Entity", details?: any) {
    return new ApiError(422, "UNPROCESSABLE_ENTITY", message, details);
  }

  static tooManyRequests(message = "Too Many Requests") {
    return new ApiError(429, "TOO_MANY_REQUESTS", message);
  }

  static internal(message = "Internal Server Error") {
    return new ApiError(500, "INTERNAL_ERROR", message);
  }
}

/**
 * Builds the error envelope the framework answers with.
 *
 * Every error response goes through this helper — a thrown `ApiError`, a
 * failed validation, an unexpected failure and the not-found answer for a
 * path no route handled — so the shape a client sees is the same wherever
 * the error came from.
 */
export const errorBody = (error: {
  code: string;
  message: string;
  details?: any;
}): ErrorEnvelope => ({
  success: false,
  error: {
    code: error.code,
    message: error.message,
    details: error.details,
  },
});
/**
 * A validation failure.
 *
 * The issues are the ones the failing schema produced, so a caller sees the
 * same detail whether the schema was written with Zod, with Valibot or by
 * hand.
 */
export class ValidationError extends Error {
  constructor(
    public issues: ReadonlyArray<StandardSchemaV1.Issue>,
    message = "Validation failed"
  ) {
    super(message);
    this.name = "ValidationError";
  }
}

/**
 * Every message in an error's `cause` chain, outermost first. Driver
 * errors hide the real message several causes deep
 * (DrizzleQueryError -> LibsqlError -> SqliteError; mysql2/pg wrap
 * similarly), so any mapping that pattern-matches only `err.message`
 * silently misses on exactly the drivers it was written for. All
 * error-shape detection (missing table, unique conflict, guard
 * table) must match against this chain, never the top message alone.
 */
export function errorChainMessages(err: unknown): string[] {
  const messages: string[] = [];
  const seen = new Set<unknown>();
  for (let e: any = err; e && !seen.has(e); e = e.cause) {
    seen.add(e);
    messages.push(String(e?.message ?? e));
  }
  return messages;
}

/** True when any message in the cause chain matches `pattern`. */
export function errorChainMatches(err: unknown, pattern: RegExp): boolean {
  return pattern.test(errorChainMessages(err).join(" "));
}
