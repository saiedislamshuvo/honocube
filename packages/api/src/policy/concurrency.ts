import {
  parseIfMatchToken,
  versionsMatch,
  requireExpectedVersion,
  nextVersionValue,
  preconditionFailedError,
  occFailedError,
} from "../policy/occ.js";

/**
 * Optimistic concurrency helpers (ETag/If-Match handling). OCC decisions are
 * part of policy: callers must either not pre-condition a write or present an
 * expected current version that still matches the storage version.
 */
export {
  parseIfMatchToken,
  versionsMatch,
  requireExpectedVersion,
  nextVersionValue,
  preconditionFailedError,
  occFailedError,
};
