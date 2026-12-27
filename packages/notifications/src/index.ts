/**
 * @honocube/notifications — per-user notification rules and dispatch.
 *
 * Port-first: persistence behind NotificationStore; your
 * `resolveRecipients` expands each rule audience (user/role/all) to
 * people. Channels are `in_app` (own inbox) and `email` (rendered/
 * sent by `@honocube/email`'s channel helper) only.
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
  NotificationEngine,
  NotifyInput,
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
  NotificationAudience,
  NotificationRecipient,
  NotificationRecipientContext,
  NotificationRecipientResolver,
  NotificationEmailHandler,
  InAppNotification,
  DispatchedNotification,
  Plugin,
  PluginContext,
} from "@honocube/contracts";

export {
  evaluateCondition,
  evaluateRule,
  renderNotification,
  validateNotificationRule,
  NOTIFICATION_CHANNEL_TYPES,
  formatRelativeTime,
} from "@honocube/contracts";
