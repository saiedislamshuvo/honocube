/**
 * Transactional outbox contracts — the kernel seam records events through a
 * consumer-supplied sink; storage and dispatch live in `@honocube/webhooks`.
 */

export type OutboxEvent =
  | "create"
  | "update"
  | "delete"
  | "batch-update"
  | "batch-delete"
  | "transition"
  | "restore"
  | string;

export type OutboxStatus = "pending" | "processing" | "delivered" | "failed";

export interface OutboxRecord<TPayload = any> {
  id: string;
  resource: string;
  recordId: string | number;
  event: OutboxEvent;
  payload: TPayload;
  headers?: Record<string, string>;
  tenantId?: string | number | null;
  status: OutboxStatus;
  attempts: number;
  lastError?: string | null;
  nextRetryAt?: string | null;
  createdAt: string;
  updatedAt?: string | null;
}

/**
 * Strips non-JSON-safe values (Drizzle columns/SQL fragments, functions,
 * cycles) from an outbox payload so records can be signed, stored and
 * replayed. Returns a plain JSON-compatible value.
 */
export function toJsonSafe(value: unknown): unknown {
  if (value === undefined || value === null) return value;
  const text = JSON.stringify(value, (_k, v) => {
    if (typeof v === "bigint") {
      // Exact string form: dropping it lost bigint columns (e.g. a
      // bigint version) from payloads; Number() would round them.
      return v.toString();
    }
    if (typeof v === "function" || typeof v === "symbol") {
      return undefined;
    }
    if (typeof v === "object" && v !== null) {
      const name = v.constructor?.name ?? "";
      if (
        typeof (v as any).toQuery === "function" ||
        name.includes("SQL") ||
        name.includes("Table") ||
        name.includes("Column")
      ) {
        return undefined;
      }
    }
    return v;
  });
  // The replacer can drop the top-level value entirely (e.g. a Column) —
  // stringify then returns undefined rather than a JSON text.
  return text === undefined ? undefined : JSON.parse(text);
}
