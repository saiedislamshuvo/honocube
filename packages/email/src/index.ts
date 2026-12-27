/**
 * @honocube/email — transactional email templates and rendering.
 *
 * Port-first: templates behind EmailTemplateStore; sending is the
 * contracts EmailPort (adapters only). (RFC 0002 §3.1, Phase 3.10.)
 */

export { createEmailPlugin } from "./plugin.js";
export type { EmailPluginOptions } from "./plugin.js";
export { createMemoryEmailTemplateStore } from "./store.js";
export type { EmailTemplateStore } from "./store.js";
export {
  extractTokens,
  validateTemplateSyntax,
  htmlToPlainText,
  renderEmailContent,
  wrapInEmailLayout,
  renderEmailTemplate,
  STANDARD_EMAIL_TOKENS,
  DEFAULT_EMAIL_LAYOUT,
  DEFAULT_EMAIL_TEMPLATES,
} from "./templates.js";

export {
  EMAIL_SEND_JOB_NAME,
  createEmailSendJob,
  emailSendJobDefinition,
  emailSendRetryPolicy,
  enqueueEmailSend,
  isRetryableEmailFailure,
} from "./jobs.js";
export type { EmailSendJobPayload, EmailSendJobOptions } from "./jobs.js";
export { deliverRenderedEmail } from "./jobs.js";
export { createNotificationEmailChannel } from "./notification.js";
export type { NotificationEmailChannelOptions } from "./notification.js";

export type {
  EmailTemplateCategory,
  EmailTokenDefinition,
  EmailTemplateLocaleOverride,
  EmailTemplate,
  EmailLayout,
  RenderedEmail,
  EmailRenderOptions,
  EmailPort,
  DispatchedNotification,
  NotificationEmailHandler,
  Plugin,
  PluginContext,
  Jobs,
} from "@honocube/contracts";
