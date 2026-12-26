/**
 * @honocube/webhooks/ui — optional screens for the webhooks plugin.
 *
 * One package per plugin: the API entry (@honocube/webhooks) stays
 * server-only with no React; screens live behind this separate
 * subpath so importing the plugin never pulls UI, and importing the
 * UI is the explicit opt-in. Peer deps (react, @honocube/core,
 * @honocube/ui, lucide-react) are only needed for this subpath.
 */

export { WebhookManagerDialog } from "./webhook-manager-dialog.js";
export { WebhookDeliveriesView } from "./webhook-deliveries-view.js";
export * from "./data.js";
export type { WebhookManagerDialogProps, WebhookDeliveriesViewProps } from "./types.js";
