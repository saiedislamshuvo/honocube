/**
 * Notification rule contracts and pure evaluation helpers — the single
 * copies live in `@honocube/contracts` (RFC 0003 Phase 2.1). Re-exported here
 * so the public `@honocube/api` surface and internal imports are unchanged.
 */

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
  NotificationAudience,
  NotificationRecipient,
  NotificationRecipientContext,
  NotificationRecipientResolver,
  NotificationEmailHandler,
} from "@honocube/contracts";

export {
  getNestedValue,
  interpolateTemplate,
  evaluateCondition,
  evaluateRule,
  renderNotification,
  formatRelativeTime,
  validateNotificationRule,
  NOTIFICATION_CHANNEL_TYPES,
} from "@honocube/contracts";
