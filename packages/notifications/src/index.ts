/**
 * @honocube/notifications — event-driven notification rules and dispatch.
 *
 * Port-first: persistence behind NotificationStore; channel senders are
 * adapters (email/slack/telegram/sms); `in_app` works out of the box.
 * (RFC 0002 §3.1, RFC 0003 Phase 3.4.)
 */

export {
  createNotificationsPlugin,
  createNotificationEngine,
  createNotificationStore,
  createMemoryNotificationStore,
} from "./plugin.js";
export type {
  NotificationsPluginOptions,
  NotificationStore,
  ChannelHandler,
  NotificationEngine,
  NotificationRuleStore,
} from "./plugin.js";
export { createMemoryNotificationRuleStore } from "./plugin.js";

export type {
  NotificationSeverity,
  NotificationChannelType,
  ConditionOperator,
  NotificationCondition,
  NotificationChannelConfig,
  NotificationTemplate,
  NotificationRule,
  InAppNotification,
  DispatchedNotification,
  Plugin,
  PluginContext,
} from "@honocube/contracts";

export {
  evaluateCondition,
  evaluateRule,
  renderNotification,
  formatRelativeTime,
} from "@honocube/contracts";
