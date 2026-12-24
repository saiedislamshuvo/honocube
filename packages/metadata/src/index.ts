/**
 * @honocube/metadata — runtime metadata field definitions.
 *
 * Port-first: persistence behind MetadataFieldDefStore; the kernel imposes no
 * schema. (RFC 0002 §3.1, RFC 0003 Phase 3.3.)
 */

export { createMetadataPlugin } from "./plugin.js";
export type { MetadataPluginOptions } from "./plugin.js";
export {
  createMemoryMetadataFieldDefStore,
  MetadataFieldDuplicateError,
  isMetadataFieldDuplicateError,
} from "./store.js";
export type { MetadataFieldDefStore } from "./store.js";

export type {
  MetadataFieldType,
  MetadataFieldDefinition,
  MetadataStore,
  Plugin,
  PluginContext,
} from "@honocube/contracts";

export { validateMetadata } from "@honocube/contracts";
