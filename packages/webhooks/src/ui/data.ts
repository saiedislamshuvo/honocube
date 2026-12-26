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
    /** POST /webhooks — create (matches WebhookManagerDialog `onSaveEndpoint` for a new endpoint). */
    async saveEndpoint(endpoint: WebhookEndpoint): Promise<WebhookEndpoint> {
      const res = await client.post<WebhookEndpoint>("/webhooks", endpoint);
      return res.data;
    },
    /**
     * PUT /webhooks/:id — partial update in place; omitted fields
     * (including the write-only secret) keep their stored values.
     */
    async updateEndpoint(endpoint: WebhookEndpoint): Promise<WebhookEndpoint> {
      const res = await client.put<WebhookEndpoint>(
        `/webhooks/${encodeURIComponent(endpoint.id)}`,
        endpoint
      );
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
