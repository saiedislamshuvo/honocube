import type { AuditFieldDiff } from "../types.js";

/**
 * Computes the field-level diff between two record snapshots, honoring the
 * audit exclude/mask field rules. Pure helper used by the audit seam.
 */
export const computeFieldDiff = (
  oldRecord: Record<string, unknown> | null | undefined,
  newRecord: Record<string, unknown> | null | undefined,
  excludeFields: Set<string>,
  maskFields: Set<string>,
  maskString: string = "********"
): AuditFieldDiff[] => {
  const diff: AuditFieldDiff[] = [];
  if (!oldRecord && !newRecord) return diff;

  const allKeys = new Set([
    ...Object.keys(oldRecord ?? {}),
    ...Object.keys(newRecord ?? {}),
  ]);

  for (const key of allKeys) {
    if (excludeFields.has(key)) continue;

    const oldVal = oldRecord ? oldRecord[key] : undefined;
    const newVal = newRecord ? newRecord[key] : undefined;

    const isDifferent =
      oldVal !== newVal &&
      JSON.stringify(oldVal) !== JSON.stringify(newVal);

    if (isDifferent) {
      const isMasked = maskFields.has(key);
      diff.push({
        field: key,
        from: isMasked ? (oldVal !== undefined ? maskString : undefined) : oldVal,
        to: isMasked ? (newVal !== undefined ? maskString : undefined) : newVal,
      });
    }
  }

  return diff;
};

/**
 * Sanitizes a record snapshot for the audit trail, applying the audit
 * exclude/mask field rules. Pure helper used by the audit seam.
 */
export const sanitizeAuditSnapshot = (
  record: Record<string, unknown> | null | undefined,
  excludeFields: Set<string>,
  maskFields: Set<string>,
  maskString: string = "********"
): Record<string, unknown> | null => {
  if (!record) return null;
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (excludeFields.has(key)) continue;
    sanitized[key] = maskFields.has(key) ? maskString : value;
  }
  return sanitized;
};
