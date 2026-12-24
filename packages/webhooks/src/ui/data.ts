/**
 * Data layer for the webhooks plugin screens, wired to the plugin's real
 * HTTP routes. Screens stay controlled (props in, callbacks out); pass
 * these functions as the callbacks, e.g.
 * `onSaveRule={client.saveRule}`. The host owns auth/tenant headers via
 * the shared ApiClient from @honocube/core.
 */
import type { ApiClient } from "@honocube/core";

import type { WebhookDeliveryRecord, WebhookEndpoint } from "@honocube/core";

export function createWebhooksClient(client: ApiClient) {
  return {
    /** GET /webhooks (secrets redacted server-side) */
    async listEndpoints(): Promise<WebhookEndpoint[]> {
      const res = await client.get<WebhookEndpoint[]>("/webhooks");
      return res.data ?? [];
    },
    /**
     * POST /webhooks — matches WebhookManagerDialog `onSaveEndpoint`.
     * The plugin has no update route yet: saving an existing endpoint id
     * answers 409, so edits need delete + recreate until an update route
     * lands (deferred backend gap, not hidden here).
     */
    async saveEndpoint(endpoint: WebhookEndpoint): Promise<WebhookEndpoint> {
      const res = await client.post<WebhookEndpoint>("/webhooks", endpoint);
      return res.data;
    },
    /** DELETE /webhooks/:id */
    async deleteEndpoint(id: string): Promise<void> {
      await client.delete(`/webhooks/${encodeURIComponent(id)}`);
    },
    /** POST /webhooks/test — matches WebhookManagerDialog `onTestEndpoint`. */
    async testEndpoint(endpoint: Partial<WebhookEndpoint>): Promise<WebhookDeliveryRecord> {
      const res = await client.post<WebhookDeliveryRecord>("/webhooks/test", {
        url: endpoint.url,
        secret: endpoint.secret,
        headers: endpoint.headers,
        event: "ping",
      });
      return res.data;
    },
    /** GET /webhooks/deliveries */
    async listDeliveries(filter: { endpointUrl?: string; event?: string; status?: string; limit?: number } = {}): Promise<WebhookDeliveryRecord[]> {
      const res = await client.get<WebhookDeliveryRecord[]>("/webhooks/deliveries", { ...filter });
      return res.data ?? [];
    },
    /** POST /webhooks/deliveries/clear — matches WebhookDeliveriesView `onClearDeliveries`. */
    async clearDeliveries(): Promise<void> {
      await client.post("/webhooks/deliveries/clear", {});
    },
    // No retry route exists on the plugin, so there is deliberately no
    // retryDelivery here; the view only shows Retry when the host
    // supplies its own onRetryDelivery.
  };
}
export type WebhooksClient = ReturnType<typeof createWebhooksClient>;
