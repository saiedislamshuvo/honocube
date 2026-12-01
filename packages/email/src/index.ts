/**
 * @honocube/email — transactional email templates and rendering.
 *
 * Port-first: templates behind EmailTemplateStore; sending is the
 * contracts EmailPort (adapters only). (RFC 0002 §3.1, Phase 3.10.)
 */

export { createEmailFeature } from "./feature.js";
export type { EmailFeatureOptions } from "./feature.js";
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

export type {
  EmailTemplateCategory,
  EmailTokenDefinition,
  EmailTemplateLocaleOverride,
  EmailTemplate,
  EmailLayout,
  RenderedEmail,
  EmailRenderOptions,
  EmailPort,
  Feature,
  FeatureContext,
} from "@honocube/contracts";
