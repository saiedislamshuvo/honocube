import { ApiError } from "../utils/errors.js";

/**
 * Shared batch-route plumbing (epic #384 phase 5): the size cap and the
 * scoped row loading every batch surface needs. Loading is strict — any
 * missing or out-of-scope id fails the whole batch before anything is
 * written (atomic batch decision), never a silent skip.
 */

export const DEFAULT_MAX_BATCH_SIZE = 100;

export function maxBatchSize(config: any): number {
  const configured = config?.maxBatchSize;
  return typeof configured === "number" && configured > 0
    ? Math.floor(configured)
    : DEFAULT_MAX_BATCH_SIZE;
}

export function assertBatchSize(config: any, count: number): void {
  const max = maxBatchSize(config);
  if (count > max) {
    throw new ApiError(
      400, "BATCH_TOO_LARGE",
      `Batch of ${count} exceeds maxBatchSize ${max}. Split the request into smaller batches.`,
      { count, maxBatchSize: max }
    );
  }
}

/**
 * Loads existing rows for batch ids under the caller's scope/tenancy.
 * Returns rows aligned with the deduplicated id order; throws 404 naming
 * every missing/out-of-scope id.
 */
export async function loadBatchRows(deps: any, ids: Array<string | number>): Promise<any[]> {
  const { config, adapter, appContext, tenancy, buildConstraintConditions } = deps;
  assertBatchSize(config, ids.length);
  const uniqueIds = [...new Set(ids.map(String))].map((s) => ids.find((i) => String(i) === s)!);
  if (uniqueIds.length === 0) return [];
  const cols = adapter.getColumns(config.table as any) as any;
  const ops = adapter.getOperators();
  const rowConditions = [
    ops.inArray(cols.id, uniqueIds),
    ...buildConstraintConditions(appContext, adapter, tenancy.writeTenantCondition || tenancy.tenantCondition),
  ];
  const existingRecords: any[] = await adapter.findMany(config.table, {
    where: rowConditions.length > 1 ? ops.and(...rowConditions) : rowConditions[0],
  }) as any[];
  const byId = new Map(existingRecords.map((r) => [String(r.id), r]));
  const missing = uniqueIds.filter((id) => !byId.has(String(id)));
  if (missing.length > 0) {
    throw new ApiError(404, "NOT_FOUND", "Some records were not found or are outside your scope.", { ids: missing });
  }
  return uniqueIds.map((id) => byId.get(String(id)));
}
