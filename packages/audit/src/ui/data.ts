/**
 * Data layer for the audit plugin screens, wired to the plugin's real
 * HTTP routes. Screens stay controlled (props in, callbacks out); pass
 * these functions as the callbacks, e.g.
 * `onSaveRule={client.saveRule}`. The host owns auth/tenant headers via
 * the shared ApiClient from @honocube/core.
 */
import type { ApiClient } from "@honocube/core";

import type { AuditEntry } from "@honocube/core";

export interface AuditListFilter {
  resource?: string;
  recordId?: string;
  action?: string;
  actorId?: string;
  limit?: number;
}

export function createAuditClient(client: ApiClient) {
  return {
    /** GET /audit-logs */
    async listEntries(filter: AuditListFilter = {}): Promise<AuditEntry[]> {
      const res = await client.get<AuditEntry[]>("/audit-logs", { ...filter });
      return res.data ?? [];
    },
    /** GET /audit-logs/resource/:resource/:recordId */
    async recordTrail(resource: string, recordId: string | number): Promise<AuditEntry[]> {
      const res = await client.get<AuditEntry[]>(
        `/audit-logs/resource/${encodeURIComponent(resource)}/${encodeURIComponent(String(recordId))}`
      );
      return res.data ?? [];
    },
    /** GET /audit-logs/:id */
    async getEntry(id: string): Promise<AuditEntry> {
      const res = await client.get<AuditEntry>(`/audit-logs/${encodeURIComponent(id)}`);
      return res.data;
    },
    /** GET /audit-logs/export?format=json */
    async exportEntries(filter: AuditListFilter = {}): Promise<AuditEntry[]> {
      const res = await client.get<AuditEntry[]>("/audit-logs/export", {
        ...filter,
        format: "json",
      });
      return res.data ?? [];
    },
    /** Download URL for GET /audit-logs/export?format=csv */
    exportCsvUrl(filter: AuditListFilter = {}): string {
      return client.buildUrl("/audit-logs/export", { ...filter, format: "csv" });
    },
    /** POST /audit-logs/clear — matches AuditTrailView `onClearAudit`. */
    async clearAudit(): Promise<void> {
      await client.post("/audit-logs/clear", {});
    },
  };
}
export type AuditClient = ReturnType<typeof createAuditClient>;
