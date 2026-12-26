/**
 * @honocube/notifications/ui — optional screens for the notifications plugin.
 *
 * One package per plugin: the API entry (@honocube/notifications) stays
 * server-only with no React; screens live behind this separate
 * subpath so importing the plugin never pulls UI, and importing the
 * UI is the explicit opt-in. Peer deps (react, @honocube/core,
 * @honocube/ui, lucide-react) are only needed for this subpath.
 */

export { NotificationBell } from "./notification-bell.js";
export { NotificationRuleDialog } from "./notification-rule-dialog.js";
export * from "./data.js";
export type { NotificationBellProps, NotificationRuleDialogProps } from "./types.js";
