/**
 * @honocube/media/ui — optional screens for the media plugin.
 *
 * One package per plugin: the API entry (@honocube/media) stays
 * server-only with no React; screens live behind this separate
 * subpath so importing the plugin never pulls UI, and importing the
 * UI is the explicit opt-in. Peer deps (react, @honocube/core,
 * @honocube/ui, lucide-react) are only needed for this subpath.
 */

export { MediaLibrary, MediaLibraryDialog, type MediaLibraryProps, type MediaLibraryDialogProps } from "./media-library.js";
export { ImagePickerField, type ImagePickerFieldProps } from "./image-picker-field.js";
export { BulkMediaIngestDialog, type BulkMediaStep } from "./bulk-media-ingest-dialog.js";
export { BulkMediaIngestButton } from "./bulk-media-ingest-button.js";
export * from "./data.js";
export { mediaFieldRenderers } from "./field-renderers.js";
export type { BulkMediaIngestDialogProps, BulkMediaIngestButtonProps } from "./types.js";
