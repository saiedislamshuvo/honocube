/**
 * @honocube/metadata/ui — optional screens for the metadata plugin.
 *
 * One package per plugin: the API entry (@honocube/metadata) stays
 * server-only with no React; screens live behind this separate
 * subpath so importing the plugin never pulls UI, and importing the
 * UI is the explicit opt-in. Peer deps (react, @honocube/core,
 * @honocube/ui, lucide-react) are only needed for this subpath.
 */

export { MetadataManagerDialog } from "./metadata-manager-dialog.js";
export { MetadataFormSection } from "./metadata-form-section.js";
export * from "./data.js";
export type { MetadataManagerDialogProps, MetadataFormSectionProps } from "./types.js";
