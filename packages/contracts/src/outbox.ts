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
