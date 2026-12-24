/**
 * Data layer for the domains plugin screens, wired to the plugin's real
 * HTTP routes. Screens stay controlled (props in, callbacks out); pass
 * these functions as the callbacks, e.g.
 * `onSaveRule={client.saveRule}`. The host owns auth/tenant headers via
 * the shared ApiClient from @honocube/core.
 */
import type { ApiClient } from "@honocube/core";

import type { DomainMapping } from "@honocube/core";

export function createDomainsClient(client: ApiClient) {
  return {
    /** GET /domains — feeds DomainSettingsView `domains`. */
    async listDomains(): Promise<DomainMapping[]> {
      const res = await client.get<DomainMapping[]>("/domains");
      return res.data ?? [];
    },
    /** POST /domains — matches `onAddDomain`/`onSave`. */
    async addDomain(domain: string, isPrimary?: boolean): Promise<DomainMapping> {
      const res = await client.post<DomainMapping>("/domains", { domain, isPrimary: isPrimary === true });
      return res.data;
    },
    /** POST /domains/:id/verify — matches `onVerifyDomain`/`onVerify`. */
    async verifyDomain(domainId: string): Promise<void> {
      await client.post(`/domains/${encodeURIComponent(domainId)}/verify`, {});
    },
    /** POST /domains/:id/primary — matches `onSetPrimary`. */
    async setPrimary(domainId: string): Promise<void> {
      await client.post(`/domains/${encodeURIComponent(domainId)}/primary`, {});
    },
    /** DELETE /domains/:id — matches `onRemoveDomain`. */
    async removeDomain(domainId: string): Promise<void> {
      await client.delete(`/domains/${encodeURIComponent(domainId)}`);
    },
  };
}
export type DomainsClient = ReturnType<typeof createDomainsClient>;
