/**
 * The notification email channel — the one connection between
 * `@honocube/notifications` (decides who gets alerted, which channel)
 * and this package (renders + sends the email).
 *
 * ```ts
 * createNotificationsPlugin({
 *   store, ruleStore, resolveRecipients,
 *   emailChannel: createNotificationEmailChannel({ store: emailStore, sender }),
 *   // or jobs mode: createNotificationEmailChannel({ store: emailStore, jobs })
 * });
 * ```
 *
 * A rule's email channel may name an `emailTemplateId`: that template
 * (tenant-scoped; another tenant's template is not found) is rendered
 * here with the event data plus `title`/`body`/`recipientId` tokens.
 * Without a template id, the notification's rendered title/body are
 * sent as subject/text — email subject/body templates are never
 * duplicated on the notification rule.
 *
 * Delivery is the shared path: inline through the `sender`
 * (`EmailPort`), or enqueued as one `email.send` job when `jobs` is
 * given (queue owns retry; register `createEmailSendJob({ sender })`
 * in your runner). One call per recipient; a recipient with no email
 * address, or a missing template, throws so the dispatch records the
 * failure instead of silently dropping the email.
 */

import type {
  DispatchedNotification,
  EmailLayout,
  EmailPort,
  Jobs,
  NotificationEmailHandler,
  PluginTenancyOptions,
} from "@honocube/contracts";
import {
  singleTenantScope,
  tenantScope,
  tenantScopeMatches,
} from "@honocube/contracts";
import { renderEmailTemplate } from "./templates.js";
import { deliverRenderedEmail } from "./jobs.js";
import type { EmailTemplateStore } from "./store.js";

export interface NotificationEmailChannelOptions {
  /**
   * Template store — required only when rules name an
   * `emailTemplateId`. Pass the same store as `createEmailPlugin`.
   */
  store?: EmailTemplateStore;
  /** Sending adapter (Resend/SES/…) for inline delivery. */
  sender?: EmailPort;
  /**
   * Opt-in background sending, same as the email plugin: enqueue one
   * `email.send` job per recipient instead of sending inline.
   */
  jobs?: Jobs;
  /** Total send attempts in jobs mode. Default 3. */
  maxAttempts?: number;
  /** Base backoff (ms) in jobs mode. Default 1000. */
  retryBackoffMs?: number;
  /** Default layout when a template has none. */
  defaultLayout?: EmailLayout;
  /** Must match the notifications/email tenancy. Default multi. */
  tenancy?: PluginTenancyOptions;
}

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export function createNotificationEmailChannel(
  options: NotificationEmailChannelOptions
): NotificationEmailHandler {
  if (!options?.sender && !options?.jobs) {
    throw new Error(
      `createNotificationEmailChannel: pass a sender (EmailPort adapter) ` +
        `for inline delivery, or jobs with createEmailSendJob({ sender }) ` +
        `registered in your runner.`
    );
  }
  if (options.jobs !== undefined && typeof options.jobs?.enqueue !== "function") {
    throw new Error(
      `createNotificationEmailChannel: jobs must be a jobs client with enqueue().`
    );
  }
  return async (notification: DispatchedNotification) => {
    const to = notification.recipient?.email?.trim();
    if (!to) {
      throw new Error(
        `notification recipient '${notification.recipient?.id}' has no email address ` +
          `(resolveRecipients must return email for the email channel)`
      );
    }
    const scope =
      options.tenancy?.mode === "single"
        ? singleTenantScope(options.tenancy)
        : notification.tenantId
          ? tenantScope(notification.tenantId)
          : undefined;
    if (!scope) {
      throw new Error(
        "notification email carries no tenant; refusing to send unstamped (fail-closed)"
      );
    }
    const templateId = notification.channel.emailTemplateId;
    let subject = notification.title;
    let text: string | undefined = notification.body;
    let html: string | undefined = `<p>${escapeHtml(notification.body)}</p>`;
    if (templateId) {
      if (!options.store) {
        throw new Error(
          `rule names email template '${templateId}' but createNotificationEmailChannel ` +
            `was given no template store`
        );
      }
      const template = await options.store.get(templateId, scope);
      if (!template || !tenantScopeMatches(scope, template.tenantId)) {
        throw new Error(`email template '${templateId}' not found for this tenant`);
      }
      const rendered = renderEmailTemplate(
        template,
        {
          ...(notification.event?.data ?? {}),
          title: notification.title,
          body: notification.body,
          severity: notification.severity,
          recipientId: notification.recipient.id,
          resource: notification.event?.resource,
        },
        { layout: options.defaultLayout }
      );
      subject = rendered.subject;
      text = rendered.text;
      html = rendered.html;
    }
    await deliverRenderedEmail(
      {
        sender: options.sender,
        jobs: options.jobs,
        maxAttempts: options.maxAttempts,
        retryBackoffMs: options.retryBackoffMs,
      },
      {
        to,
        subject,
        html,
        text,
        ...(templateId ? { templateId } : {}),
      },
      {
        tenantId: scope.tenantId,
        idempotencyKey: `notification:${notification.id}`,
      }
    );
  };
}
