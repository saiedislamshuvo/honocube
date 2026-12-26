/**
 * @honocube/automation/ui — optional screens for the automation plugin.
 *
 * One package per plugin: the API entry (@honocube/automation) stays
 * server-only with no React; screens live behind this separate
 * subpath so importing the plugin never pulls UI, and importing the
 * UI is the explicit opt-in. Peer deps (react, @honocube/core,
 * @honocube/ui, lucide-react) are only needed for this subpath.
 */

export { AutomationRuleDialog } from "./automation-rule-dialog.js";
export { AutomationHistoryView } from "./automation-history-view.js";
export * from "./data.js";
export type { AutomationRuleDialogProps, AutomationHistoryViewProps } from "./types.js";
