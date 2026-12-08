/**
 * @honocube/notifications — event-driven notification rules and dispatch.
 *
 * Port-first: persistence behind NotificationStore; channel senders are
 * adapters (email/slack/telegram/sms); `in_app` works out of the box.
 * (RFC 0002 §3.1, RFC 0003 Phase 3.4.)
 */

export {
  createNotificationsFeature,
  createNotificationEngine,
  createNotificationStore,
} from "./feature.js";
export type {
  NotificationsFeatureOptions,
  NotificationStore,
  ChannelHandler,
  NotificationEngine,
  NotificationRuleStore,
} from "./feature.js";
export { createMemoryNotificationRuleStore } from "./feature.js";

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
  Feature,
  FeatureContext,
} from "@honocube/contracts";

export {
  evaluateCondition,
  evaluateRule,
  renderNotification,
  formatRelativeTime,
} from "@honocube/contracts";
