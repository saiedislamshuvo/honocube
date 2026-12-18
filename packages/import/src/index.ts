/**
 * @honocube/import — declarative CSV/TSV import with FK resolution.
 *
 * The executor receives everything kernel-owned through its request
 * context. (RFC 0002 §3.1, Phase 3.7.)
 */

export { createImportPlugin, handleImport } from "./plugin.js";
export type { ImportRequest } from "./plugin.js";
export {
  parseCsv,
  escapeCsvCell,
  serializeCsv,
  generateCsvTemplate,
  downloadCsvFile,
  chunkArray,
  importInChunks,
} from "./csv.js";
export type {
  ParseCsvOptions,
  ParsedCsvResult,
  ImportChunkResult,
  ImportInChunksProgress,
  ImportInChunksOptions,
  ImportInChunksSummary,
} from "./csv.js";
export type { Plugin, PluginContext } from "@honocube/contracts";
