/**
 * @honocube/import/ui — optional screens for the import plugin.
 *
 * One package per plugin: the API entry (@honocube/import) stays
 * server-only with no React; screens live behind this separate
 * subpath so importing the plugin never pulls UI, and importing the
 * UI is the explicit opt-in. Peer deps (react, @honocube/core,
 * @honocube/ui, lucide-react) are only needed for this subpath.
 */

/**
 * Import screens. The import plugin mounts no admin routes of its own:
 * ImportDialog is wired through the resource binding in @honocube/core
 * (POST /<resource>/import, opt-in per resource) using the ApiClient
 * from AppProvider context, and parses CSV in the browser with this
 * package's pure helpers. Importing this subpath is the opt-in.
 */
export { ImportDialog, type ImportDialogProps, type ImportStep } from "./import-dialog.js";
export { ImportButton, type ImportButtonProps } from "./import-button.js";
