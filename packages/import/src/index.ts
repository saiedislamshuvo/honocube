/**
 * @honocube/import — declarative CSV/TSV import with FK resolution and
 * async chunked jobs.
 *
 * Port-first: jobs behind ImportJobStore; the executor receives everything
 * kernel-owned through its request context. (RFC 0002 §3.1, Phase 3.7.)
 */

export { createImportFeature, handleImport, createMemoryImportJobStore } from "./feature.js";
export type { ImportFeatureOptions, ImportRequest, ImportJob, ImportJobStore } from "./feature.js";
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
export type { Feature, FeatureContext } from "@honocube/contracts";
