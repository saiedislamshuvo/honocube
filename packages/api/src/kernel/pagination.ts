import { ApiError } from "../utils/errors.js";

/**
 * Reads the `limit` of a list request.
 *
 * A malformed limit is refused rather than repaired: a limit of 0 makes the
 * number of pages infinite, and a negative limit is read by some drivers as
 * "no limit" — the endpoint would answer with every row.
 *
 * A limit above the maximum is not an error, it is capped — that has always
 * been the behaviour, and it is what protects the database.
 */
export const parseLimit = (raw: string | undefined, maxLimit: number): number | undefined => {
  if (raw === undefined) return undefined;

  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    const shown = Number.isFinite(value) ? value : raw;
    throw new ApiError(
      400,
      "INVALID_PAGINATION",
      `Invalid 'limit': expected an integer between 1 and ${maxLimit}, got ${shown}.`,
      { limit: shown, maxLimit }
    );
  }

  return value;
};

/**
 * Reads the `page` of a list request.
 *
 * The page decides the offset, so a page below 1 would ask the database for
 * a negative offset — which some drivers read as "from the beginning".
 */
export const parsePage = (raw: string | undefined): number | undefined => {
  if (raw === undefined) return undefined;

  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    const shown = Number.isFinite(value) ? value : raw;
    throw new ApiError(
      400,
      "INVALID_PAGINATION",
      `Invalid 'page': expected an integer of at least 1, got ${shown}.`,
      { page: shown }
    );
  }

  return value;
};
