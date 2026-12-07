/**
 * Timestamp field resolution for a resource. Reads the configured timestamps
 * option and produces the concrete column names used when stamping created
 * and modified times on writes.
 */
export const getTimestampFieldsFor = (config: any): { created: string | false; updated: string | false } | null => {
  if (!config.timestamps) return null;
  if (typeof config.timestamps === "boolean") {
    return { created: "createdAt", updated: "updatedAt" };
  }
  return {
    created: config.timestamps.createdAt ?? "createdAt",
    updated: config.timestamps.updatedAt ?? "updatedAt",
  };
};
