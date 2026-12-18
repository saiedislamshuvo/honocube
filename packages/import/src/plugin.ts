/**
 * createImportPlugin — declarative CSV/TSV import (RFC 0003 Phase 3.7).
 *
 * Provides the kernel's `importExecutor` hook (the FK-resolution engine)
 * behind the per-resource `POST /import` route (`dryRun: true` previews).
 * It mounts no admin routes of its own and owns no tables.
 */

import type { InternalPlugin } from "@honocube/contracts";
import { handleImport, type ImportRequest } from "./engine.js";

export function createImportPlugin(): InternalPlugin {
  return {
    name: "import",
    apiVersion: 1,
    capabilities: {},
    permissions: ["import:execute"],

    importExecutor(req) {
      return handleImport(req as unknown as ImportRequest);
    },

    register() {},
  };
}

export { handleImport } from "./engine.js";
export type { ImportRequest } from "./engine.js";
export {
  parseCsv,
  escapeCsvCell,
  serializeCsv,
  generateCsvTemplate,
  downloadCsvFile,
  chunkArray,
} from "./csv.js";
export type { ParseCsvOptions, ParsedCsvResult, ImportChunkResult } from "./csv.js";
