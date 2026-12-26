/**
 * @honocube/domains/ui — optional screens for the domains plugin.
 *
 * One package per plugin: the API entry (@honocube/domains) stays
 * server-only with no React; screens live behind this separate
 * subpath so importing the plugin never pulls UI, and importing the
 * UI is the explicit opt-in. Peer deps (react, @honocube/core,
 * @honocube/ui, lucide-react) are only needed for this subpath.
 */

export { DomainSettingsView } from "./domain-settings-view.js";
export { CustomDomainDialog } from "./custom-domain-dialog.js";
export * from "./data.js";
export type { CustomDomainDialogProps, DomainSettingsViewProps } from "./types.js";
