/**
 * Small guards used across the resource pipeline. Pure helpers.
 */

/**
 * Whether a value is something the framework recurses into.
 *
 * `finalize` and `processUploads` both walk nested values, and both have to
 * skip the values that are not containers. A string, a number or a boolean
 * would otherwise be spread into an object — a string into its characters —
 * which is nonsense output rather than the value the caller sent.
 */
export const isRecursable = (value: unknown): boolean => typeof value === "object" && value !== null;

/**
 * The body Hono's built-in not-found handler answers with.
 *
 * A response carrying exactly this body is the framework's own fallback; the
 * resource not-found handler replaces it with the error envelope. A not-found
 * handler installed by the application answers with something else and is
 * left alone.
 */
export const DEFAULT_NOT_FOUND_BODY = "404 Not Found";

/**
 * Whether a response is Hono's built-in not-found answer.
 */
export const isDefaultNotFound = async (res: Response): Promise<boolean> => {
  if (res.status !== 404) return false;
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("text/plain")) return false;
  try {
    return (await res.clone().text()) === DEFAULT_NOT_FOUND_BODY;
  } catch {
    return false;
  }
};
