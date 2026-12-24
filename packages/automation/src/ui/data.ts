/**
 * Data layer for the automation plugin screens, wired to the plugin's real
 * HTTP routes. Screens stay controlled (props in, callbacks out); pass
 * these functions as the callbacks, e.g.
 * `onSaveRule={client.saveRule}`. The host owns auth/tenant headers via
 * the shared ApiClient from @honocube/core.
 */
import type { ApiClient } from "@honocube/core";

import type { AutomationExecutionResult, AutomationRule } from "@honocube/core";

export function createAutomationClient(client: ApiClient) {
  return {
    /** GET /automations */
    async listRules(resource?: string): Promise<AutomationRule[]> {
      const res = await client.get<AutomationRule[]>("/automations", resource ? { resource } : undefined);
      return res.data ?? [];
    },
    /** POST /automations (new) or PUT /automations/:id (existing) — matches AutomationRuleDialog `onSaveRule` when bound with the known ids. */
    async saveRule(rule: AutomationRule, existingIds?: ReadonlySet<string>): Promise<AutomationRule> {
      if (rule.id && existingIds?.has(rule.id)) {
        const res = await client.put<AutomationRule>(`/automations/${encodeURIComponent(rule.id)}`, rule);
        return res.data;
      }
      const res = await client.post<AutomationRule>("/automations", rule);
      return res.data;
    },
    /** DELETE /automations/:id */
    async deleteRule(id: string): Promise<void> {
      await client.delete(`/automations/${encodeURIComponent(id)}`);
    },
    /** GET /automations/logs — feeds AutomationHistoryView `logs`. There is no clear-logs route, so no clearLogs here. */
    async listLogs(): Promise<AutomationExecutionResult[]> {
      const res = await client.get<AutomationExecutionResult[]>("/automations/logs");
      return res.data ?? [];
    },
    /** POST /automations/test */
    async testRule(rule: AutomationRule, mockEvent: Record<string, unknown> = {}): Promise<unknown> {
      const res = await client.post("/automations/test", { rule, mockEvent });
      return res.data ?? res;
    },
  };
}
export type AutomationClient = ReturnType<typeof createAutomationClient>;
