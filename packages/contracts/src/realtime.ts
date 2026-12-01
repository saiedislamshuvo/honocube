/**
 * Realtime event contract shared by the server event bus and the client.
 */

export interface RealtimeEvent<T = any> {
  id: string;
  type: "create" | "update" | "delete" | "batch-update" | "batch-delete" | "import" | "custom" | string;
  resource: string;
  data?: T;
  ids?: (string | number)[];
  tenantId?: string;
  timestamp: number;
  meta?: Record<string, unknown>;
}
