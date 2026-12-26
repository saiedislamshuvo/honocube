/**
 * @honocube/audit/ui — optional screens for the audit plugin.
 *
 * One package per plugin: the API entry (@honocube/audit) stays
 * server-only with no React; screens live behind this separate
 * subpath so importing the plugin never pulls UI, and importing the
 * UI is the explicit opt-in. Peer deps (react, @honocube/core,
 * @honocube/ui, lucide-react) are only needed for this subpath.
 */

export { AuditTrailView } from "./audit-trail-view.js";
export * from "./data.js";
export type { AuditTrailViewProps } from "./types.js";
