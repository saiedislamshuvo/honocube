/**
 * Notification rule contracts and pure evaluation helpers — shared by the
 * notifications engine (`@honocube/notifications`) and its admin UI.
 *
 * Notifications are per-user: every rule names an {@link NotificationAudience}
 * (one user, a role, or everyone in the tenant), the developer's user
 * resolver expands it to recipients, and each recipient gets their own
 * inbox row / email. There is no tenant-wide shared inbox.
 *
 * Channels are `in_app` and `email` only. Slack/SMS/etc. are not
 * supported yet — a rule naming another channel is rejected loudly
 * ({@link validateNotificationRule}), never silently dropped. Email
 * rendering/sending belongs to `@honocube/email`; notifications only
 * decide who gets alerted and through which channel.
 */

import { getNestedValue, interpolateTemplate } from "./template.js";
import { tenantIdsEqual } from "./plugin-tenant.js";

export type NotificationSeverity = "info" | "warning" | "error" | "success";

/** The only delivery channels. `in_app` is the per-user inbox; `email`
 * is rendered/sent by `@honocube/email` through its channel helper. */
export type NotificationChannelType = "in_app" | "email";

export const NOTIFICATION_CHANNEL_TYPES: readonly NotificationChannelType[] = [
  "in_app",
  "email",
];

export type ConditionOperator =
  | "equals"
  | "not_equals"
  | "greater_than"
  | "less_than"
  | "greater_than_or_equal"
  | "less_than_or_equal"
  | "contains"
  | "starts_with"
  | "ends_with"
  | "in"
  | "not_in"
  | "is_empty"
  | "is_not_empty"
  | "changed";

export interface NotificationCondition {
  field: string;
  operator: ConditionOperator;
  value?: any;
}

export interface NotificationChannelConfig {
  type: NotificationChannelType;
  /**
   * Email channel only: id of an `@honocube/email` template to render
   * (subject/body/layout live there, not duplicated on the rule).
   * Omitted = the rule's rendered title/body are sent as subject/text.
   */
  emailTemplateId?: string;
}

/** In-app message template: title/body shown in the recipient's inbox. */
export interface NotificationTemplate {
  title: string;
  body: string;
  severity?: NotificationSeverity;
}

/**
 * Who a rule alerts. The developer's user resolver expands this to
 * concrete recipients at dispatch time — Honocube owns no user table.
 * `all` means every user in the rule's tenant (every user, in single
 * mode); tenant scope never widens beyond the rule/event tenant.
 */
export type NotificationAudience =
  | { type: "user"; userId: string }
  | { type: "role"; role: string }
  | { type: "all" };

/** One concrete person a notification is delivered to. */
export interface NotificationRecipient {
  /** The app's user id — the inbox owner. Required, never empty. */
  id: string;
  /** Needed only when a rule uses the email channel. */
  email?: string;
}

/** Context handed to the developer's user resolver at dispatch. */
export interface NotificationRecipientContext {
  /** Rule/event tenant; undefined in single mode. */
  tenantId?: string;
  rule: NotificationRule;
  event: any;
}

/**
 * Developer-supplied expansion of a rule audience to recipients
 * (their user table / auth system is the source of truth). Return
 * one entry per person; duplicates by id are collapsed.
 */
export type NotificationRecipientResolver = (
  audience: NotificationAudience,
  context: NotificationRecipientContext
) => NotificationRecipient[] | Promise<NotificationRecipient[]>;

export interface NotificationRule {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  resource: string; // e.g. "orders", "inventory", or "*"
  event?: string; // e.g. "create", "update", "delete", or "*"
  conditions?: NotificationCondition[];
  matchAll?: boolean; // true = AND, false = OR (default true)
  /** Who gets alerted — required; there is no tenant-wide inbox. */
  audience: NotificationAudience;
  template: NotificationTemplate;
  channels: NotificationChannelConfig[];
  tenantId?: string;
}

export interface InAppNotification {
  id: string;
  /** Inbox owner. Required — list/read/delete are own-inbox only. */
  recipientId: string;
  ruleId?: string;
  title: string;
  body: string;
  severity: NotificationSeverity;
  resource?: string;
  recordId?: string | number;
  data?: any;
  read: boolean;
  createdAt: number;
  tenantId?: string;
}

export interface DispatchedNotification {
  id: string;
  ruleId: string;
  /** The one recipient this dispatch is for. */
  recipient: NotificationRecipient;
  channel: NotificationChannelConfig;
  title: string;
  body: string;
  severity: NotificationSeverity;
  event: any;
  timestamp: number;
  tenantId?: string;
  /** Missing sender or transport failure; successful persisted dispatch may be absent. */
  error?: string;
}

/**
 * The email channel seam: notifications decide recipient + channel,
 * `@honocube/email` renders and sends (`createNotificationEmailChannel`
 * there implements this). One call per recipient.
 */
export type NotificationEmailHandler = (
  notification: DispatchedNotification
) => Promise<void> | void;

/**
 * Validates a rule's audience + channels. Returns an error message, or
 * null when valid. Unsupported channels (slack/sms/webhook/…) and a
 * missing audience are rejected — never silently ignored.
 */
export function validateNotificationRule(rule: any): string | null {
  if (!rule || typeof rule !== "object") return "notification rule is required";
  const audience = rule.audience;
  if (!audience || typeof audience !== "object") {
    return "notification rule audience is required (user, role, or all)";
  }
  if (audience.type === "user") {
    if (typeof audience.userId !== "string" || audience.userId.trim() === "") {
      return "notification audience user needs a userId";
    }
  } else if (audience.type === "role") {
    if (typeof audience.role !== "string" || audience.role.trim() === "") {
      return "notification audience role needs a role name";
    }
  } else if (audience.type !== "all") {
    return `unsupported notification audience '${String(audience.type)}' (user, role, or all)`;
  }
  if (!Array.isArray(rule.channels) || rule.channels.length === 0) {
    return "notification rule needs at least one channel (in_app or email)";
  }
  for (const channel of rule.channels) {
    if (!channel || !NOTIFICATION_CHANNEL_TYPES.includes(channel.type)) {
      return `unsupported notification channel '${String(channel?.type)}' (in_app or email only)`;
    }
    if (
      channel.emailTemplateId !== undefined &&
      (channel.type !== "email" ||
        typeof channel.emailTemplateId !== "string" ||
        channel.emailTemplateId.trim() === "")
    ) {
      return "emailTemplateId is only valid on the email channel";
    }
  }
  if (!rule.template || typeof rule.template.title !== "string" || typeof rule.template.body !== "string") {
    return "notification rule template title and body are required";
  }
  return null;
}

/**
 * Evaluates whether a single condition holds true for a record.
 */
export function evaluateCondition(
  record: any,
  condition: NotificationCondition,
  previousRecord?: any
): boolean {
  if (!record || typeof record !== "object") return false;

  const actualValue = getNestedValue(record, condition.field);
  const targetValue = condition.value;

  switch (condition.operator) {
    case "equals":
      return String(actualValue) === String(targetValue);

    case "not_equals":
      return String(actualValue) !== String(targetValue);

    case "greater_than": {
      const a = Number(actualValue);
      const b = Number(targetValue);
      return !isNaN(a) && !isNaN(b) && a > b;
    }

    case "less_than": {
      const a = Number(actualValue);
      const b = Number(targetValue);
      return !isNaN(a) && !isNaN(b) && a < b;
    }

    case "greater_than_or_equal": {
      const a = Number(actualValue);
      const b = Number(targetValue);
      return !isNaN(a) && !isNaN(b) && a >= b;
    }

    case "less_than_or_equal": {
      const a = Number(actualValue);
      const b = Number(targetValue);
      return !isNaN(a) && !isNaN(b) && a <= b;
    }

    case "contains":
      if (actualValue === undefined || actualValue === null) return false;
      return String(actualValue)
        .toLowerCase()
        .includes(String(targetValue).toLowerCase());

    case "starts_with":
      if (actualValue === undefined || actualValue === null) return false;
      return String(actualValue)
        .toLowerCase()
        .startsWith(String(targetValue).toLowerCase());

    case "ends_with":
      if (actualValue === undefined || actualValue === null) return false;
      return String(actualValue)
        .toLowerCase()
        .endsWith(String(targetValue).toLowerCase());

    case "in":
      if (Array.isArray(targetValue)) {
        return targetValue.some((item) => String(item) === String(actualValue));
      }
      return false;

    case "not_in":
      if (Array.isArray(targetValue)) {
        return !targetValue.some((item) => String(item) === String(actualValue));
      }
      return true;

    case "is_empty":
      return (
        actualValue === undefined ||
        actualValue === null ||
        actualValue === "" ||
        (Array.isArray(actualValue) && actualValue.length === 0)
      );

    case "is_not_empty":
      return (
        actualValue !== undefined &&
        actualValue !== null &&
        actualValue !== "" &&
        (!Array.isArray(actualValue) || actualValue.length > 0)
      );

    case "changed": {
      if (!previousRecord) return true;
      const prevVal = getNestedValue(previousRecord, condition.field);
      return String(actualValue) !== String(prevVal);
    }

    default:
      return false;
  }
}

/**
 * Evaluates whether a NotificationRule matches an incoming event.
 */
export function evaluateRule(
  rule: NotificationRule,
  event: {
    resource: string;
    type: string;
    data?: any;
    previousData?: any;
    tenantId?: string;
  }
): boolean {
  if (!rule.enabled) return false;

  // 1. Check resource match
  if (rule.resource !== "*" && rule.resource !== event.resource) {
    return false;
  }

  // 2. Check event type match
  if (rule.event && rule.event !== "*" && rule.event !== event.type) {
    return false;
  }

  // 3. Tenant match is equality (H7): an unstamped (global) rule never
  // fires for a tenant event, and a tenant rule never fires for a
  // tenant-less event. Both unstamped is standalone single-tenant use.
  if (!tenantIdsEqual(rule.tenantId, event.tenantId)) {
    return false;
  }

  // 4. Check conditions
  const conditions = rule.conditions || [];
  if (conditions.length === 0) return true;

  const record = event.data || {};
  const matchAll = rule.matchAll !== false; // Default AND

  if (matchAll) {
    return conditions.every((cond) => evaluateCondition(record, cond, event.previousData));
  } else {
    return conditions.some((cond) => evaluateCondition(record, cond, event.previousData));
  }
}

/**
 * Renders notification title, body, and severity from rule template and event data.
 */
export function renderNotification(
  rule: NotificationRule,
  event: {
    resource: string;
    type: string;
    data?: any;
    [key: string]: any;
  }
): { title: string; body: string; severity: NotificationSeverity } {
  const data = event.data || event;
  const title = interpolateTemplate(rule.template.title, data);
  const body = interpolateTemplate(rule.template.body, data);
  const severity = rule.template.severity || "info";

  return { title, body, severity };
}

/**
 * Returns a human-readable relative time string (e.g. "Just now", "5m ago", "2h ago", "Yesterday").
 */
export function formatRelativeTime(timestamp: number | string | Date): string {
  const date = typeof timestamp === "object" ? timestamp.getTime() : new Date(timestamp).getTime();
  if (isNaN(date)) return "";

  const now = Date.now();
  const diffMs = now - date;
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHours = Math.floor(diffMin / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffSec < 45) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 30) return `${diffDays}d ago`;

  return new Date(date).toLocaleDateString();
}
