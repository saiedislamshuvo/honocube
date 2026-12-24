/**
 * @honocube/custom-fields — runtime custom field definitions.
 *
 * Port-first: persistence behind CustomFieldDefStore; the kernel imposes no
 * schema. (RFC 0002 §3.1, RFC 0003 Phase 3.3.)
 */

export { createCustomFieldsPlugin } from "./plugin.js";
export type { CustomFieldsPluginOptions } from "./plugin.js";
export {
  createMemoryCustomFieldDefStore,
  CustomFieldDuplicateError,
  isCustomFieldDuplicateError,
} from "./store.js";
export type { CustomFieldDefStore } from "./store.js";

export type {
  CustomFieldType,
  CustomFieldDefinition,
  CustomFieldsStore,
  Plugin,
  PluginContext,
} from "@honocube/contracts";

export { validateCustomFields } from "@honocube/contracts";
