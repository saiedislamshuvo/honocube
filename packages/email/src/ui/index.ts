/**
 * @honocube/email/ui — optional screens for the email plugin.
 *
 * One package per plugin: the API entry (@honocube/email) stays
 * server-only with no React; screens live behind this separate
 * subpath so importing the plugin never pulls UI, and importing the
 * UI is the explicit opt-in. Peer deps (react, @honocube/core,
 * @honocube/ui, lucide-react) are only needed for this subpath.
 */

export { EmailTemplatesManager } from "./email-templates-manager.js";
export { EmailTemplateEditorDialog } from "./email-template-editor-dialog.js";
export { TokenPicker } from "./token-picker.js";
export * from "./data.js";
export type { EmailTemplateEditorDialogProps, EmailTemplatesManagerProps, TokenPickerProps } from "./types.js";
