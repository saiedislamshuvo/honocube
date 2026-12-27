/**
 * @honocube/metadata — per-resource metadata: typed field definitions
 * plus per-record values in the resource's own `<resource>_metadatas`
 * table.
 *
 * Port-first: persistence behind MetadataDefinitionStore /
 * MetadataValueStore, passed explicitly; the kernel imposes no
 * schema. (RFC 0002 §3.1.) Enable per resource with `metadata: true`
 * on the resource config.
 */

export { createMetadataPlugin } from "./plugin.js";
export type { MetadataPluginOptions } from "./plugin.js";
export {
  createMetadataService,
  MetadataNotEnabledError,
  isMetadataNotEnabledError,
} from "./service.js";
export type { MetadataService, MetadataServiceOptions } from "./service.js";
export {
  createMemoryMetadataDefinitionStore,
  createMemoryMetadataValueStore,
  MetadataDefinitionDuplicateError,
  isMetadataDefinitionDuplicateError,
} from "./store.js";
export type { MetadataDefinitionStore, MetadataValueStore } from "./store.js";

export type {
  MetadataFieldType,
  MetadataFieldDefinition,
  MetadataValues,
  MetadataRecord,
  MetadataValidationResult,
  Plugin,
  PluginContext,
} from "@honocube/contracts";

export {
  METADATA_FIELD_TYPES,
  MetadataValidationError,
  isMetadataValidationError,
  validateMetadataDefinition,
  validateMetadataValues,
  effectiveDefinitions,
  effectiveMetadataValues,
} from "@honocube/contracts";
