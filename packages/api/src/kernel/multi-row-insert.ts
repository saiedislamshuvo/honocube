import type { AdapterCapabilities } from "../adapters/base.js";

/**
 * Safe-subset multi-row INSERT planning for atomic batch creates.
 *
 * Consecutive prepared create units may collapse into chunked
 * `INSERT ... VALUES (...), (...), ...` statements only when every
 * unit in the run is eligible (the pipeline decides eligibility:
 * no relation payload, no outbox enlistment, adapter opt-in via
 * `insertManyStmt`/`insertMany`, returning dialect or client ids,
 * and no per-unit identity consumer without a client id) and every
 * unit's prepared payload has the identical key set. Anything else
 * keeps the existing per-row path — safety over speed.
 *
 * Chunking is by bind-parameter budget: `rowsPerChunk =
 * floor(maxParams / columns)`, minimum 1. `maxParams` comes from
 * `AdapterCapabilities` (D1 100, SQLite 32766, PostgreSQL/MySQL
 * 65535); an adapter that does not declare it is treated as unknown
 * and budgeted conservatively at 100.
 */

export function resolveMaxParams(caps: AdapterCapabilities | undefined): number {
  const declared = caps?.maxParams;
  if (typeof declared === "number" && Number.isFinite(declared) && declared >= 1) {
    return Math.floor(declared);
  }
  // Unknown budget (custom adapter without maxParams): conservative.
  // The Drizzle adapter always declares the dialect/driver budget.
  return 100;
}

export function rowsPerChunk(maxParams: number, columns: number): number {
  if (columns < 1) return 1;
  return Math.max(1, Math.floor(maxParams / columns));
}

/**
 * Payload shape that is safe to bind as one row of a multi-row
 * INSERT: a non-empty plain key set with no `undefined` values
 * (dialects disagree on DEFAULT placeholders inside VALUES lists)
 * and no SQL-expression values (their bind-parameter count is not
 * the column count, so the chunk budget would be a guess).
 */
function multiRowKeySet(data: unknown): string | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const keys = Object.keys(data as Record<string, unknown>);
  if (keys.length === 0) return null;
  for (const key of keys) {
    const value = (data as Record<string, unknown>)[key];
    if (value === undefined) return null;
    if (typeof value === "function" || typeof value === "symbol") return null;
    if (value !== null && typeof value === "object" && "queryChunks" in (value as object)) {
      return null;
    }
  }
  return keys.slice().sort().join("\u0000");
}

/**
 * Plans the multi-row chunks for the run of consecutive eligible
 * create units starting at `units[start]`. Returns the chunks
 * (each a list of units, in order) when the run has at least two
 * units with identical prepared key sets, otherwise `null` and the
 * caller writes `units[start]` per-row as before.
 */
export function planMultiRowChunks(
  units: any[],
  start: number,
  eligible: (unit: any) => boolean,
  maxParams: number
): any[][] | null {
  const first = units[start];
  if (!first || first.kind !== "create" || first.unchanged) return null;
  if (!eligible(first)) return null;
  const keySet = multiRowKeySet(first.data);
  if (keySet === null) return null;

  const run: any[] = [first];
  for (let i = start + 1; i < units.length; i++) {
    const unit = units[i];
    if (!unit || unit.kind !== "create" || unit.unchanged) break;
    if (!eligible(unit)) break;
    if (multiRowKeySet(unit.data) !== keySet) break;
    run.push(unit);
  }
  if (run.length < 2) return null;

  const columns = Object.keys(first.data).length;
  const size = rowsPerChunk(maxParams, columns);
  const chunks: any[][] = [];
  for (let i = 0; i < run.length; i += size) {
    chunks.push(run.slice(i, i + size));
  }
  return chunks;
}

/**
 * Extracts returned rows from a multi-row insert outcome across
 * dialects: RETURNING row arrays, D1 `{ results: [...] }`, libSQL /
 * node-postgres `{ rows: [...] }`. A MySQL result packet (or its
 * `[packet, fields]` tuple) carries no rows and yields `[]` — the
 * caller then falls back to the client-id payload per unit.
 */
export function extractReturnedRows(raw: unknown): any[] {
  if (Array.isArray(raw)) {
    if (raw.length > 0 && raw[0] && typeof raw[0] === "object" &&
        ("affectedRows" in raw[0] || "insertId" in raw[0])) {
      return [];
    }
    return raw;
  }
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    if (Array.isArray(r.results)) return r.results;
    if (Array.isArray(r.rows)) return r.rows;
  }
  return [];
}

/**
 * Maps returned rows back to the units of one chunk. Units with a
 * client id are matched by that id (RETURNING order is not a
 * contract); a client-id unit whose row is absent stays unmapped
 * rather than receiving another unit's record. Remaining units
 * (generated ids, only eligible when nothing needs per-unit
 * identity) take the remaining rows in position order.
 */
export function mapReturnedRows(units: any[], rows: any[]): Map<any, any> {
  const mapped = new Map<any, any>();
  const used = new Set<number>();
  const byId = new Map<string, number>();
  rows.forEach((row, index) => {
    if (row && typeof row === "object" && row.id !== undefined && row.id !== null) {
      const key = String(row.id);
      if (!byId.has(key)) byId.set(key, index);
    }
  });
  for (const unit of units) {
    const clientId = unit.data?.id;
    if (clientId === undefined || clientId === null) continue;
    const index = byId.get(String(clientId));
    if (index !== undefined && !used.has(index)) {
      used.add(index);
      mapped.set(unit, rows[index]);
    }
  }
  let cursor = 0;
  for (const unit of units) {
    if (mapped.has(unit)) continue;
    if (unit.data?.id !== undefined && unit.data?.id !== null) continue;
    while (cursor < rows.length && used.has(cursor)) cursor++;
    if (cursor >= rows.length) break;
    used.add(cursor);
    mapped.set(unit, rows[cursor]);
    cursor++;
  }
  return mapped;
}
