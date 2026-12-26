/**
 * Screen prop types for the email plugin UI. They live with the
 * screens (one package per plugin), not in headless @honocube/core
 * or in @honocube/app.
 */
import type { EmailTemplate, EmailLayout, EmailTokenDefinition, RenderedEmail } from "@honocube/contracts";

export interface EmailTemplateEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  template?: Partial<EmailTemplate>;
  layouts?: EmailLayout[];
  availableTokens?: EmailTokenDefinition[];
  onSave?: (template: EmailTemplate) => void | Promise<void>;
  onSendTest?: (to: string, rendered: RenderedEmail) => void | Promise<void>;
  sampleData?: Record<string, any>;
  className?: string;
}

export interface EmailTemplatesManagerProps {
  templates?: EmailTemplate[];
  layouts?: EmailLayout[];
  availableTokens?: EmailTokenDefinition[];
  onSaveTemplate?: (template: EmailTemplate) => void | Promise<void>;
  onDeleteTemplate?: (templateId: string) => void | Promise<void>;
  onSendTest?: (to: string, rendered: RenderedEmail) => void | Promise<void>;
  className?: string;
}

export interface TokenPickerProps {
  tokens?: EmailTokenDefinition[];
  onSelectToken: (token: string) => void;
  className?: string;
  buttonLabel?: string;
}
