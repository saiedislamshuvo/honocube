/**
 * Email template contracts shared by @honocube/email (engine) and the admin
 * UI. (RFC 0003 Phase 3.10 — types in contracts, engine in the package.)
 */

export type EmailTemplateCategory =
  | "transactional"
  | "auth"
  | "billing"
  | "marketing"
  | "system";

export interface EmailTokenDefinition {
  token: string;
  label: string;
  category: string;
  sampleValue?: string | number;
  description?: string;
}

export interface EmailTemplateLocaleOverride {
  subject?: string;
  previewText?: string;
  bodyHtml?: string;
  bodyText?: string;
}

export interface EmailTemplate {
  id: string;
  name: string;
  description?: string;
  category: EmailTemplateCategory;
  subject: string;
  previewText?: string;
  bodyHtml: string;
  bodyText?: string;
  locale?: string;
  translations?: Record<string, EmailTemplateLocaleOverride>;
  tokens?: EmailTokenDefinition[];
  senderName?: string;
  senderEmail?: string;
  replyTo?: string;
  layoutId?: string;
  active: boolean;
  tenantId?: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface EmailLayout {
  id: string;
  name: string;
  companyName?: string;
  logoUrl?: string;
  primaryColor?: string;
  bodyBackgroundColor?: string;
  contentBackgroundColor?: string;
  headerHtml?: string;
  footerHtml?: string;
  footerText?: string;
  unsubscribeUrl?: string;
}

export interface RenderedEmail {
  subject: string;
  previewText: string;
  html: string;
  text: string;
  senderName?: string;
  senderEmail?: string;
  replyTo?: string;
  missingTokens: string[];
}

export interface EmailRenderOptions {
  locale?: string;
  layout?: EmailLayout | null;
  customFormatters?: Record<string, (val: any) => string>;
}

/**
 * Extracts all unique dynamic tokens from a template string,
 * ignoring control flow keywords like #if, /if, #each, /each, etc.
 */
