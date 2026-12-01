/**
 * createImportFeature — declarative CSV/TSV import (RFC 0003 Phase 3.7).
 *
 * Provides the kernel's `importExecutor` (the FK-resolution engine) and
 * `importTemplate` hooks, plus `/import-jobs*` admin routes for async
 * chunked jobs over the ImportJobStore port.
 */

import type { Feature, FeatureContext } from "@honocube/contracts";
import { handleImport, type ImportRequest } from "./engine.js";
import { buildImportTemplate } from "./template.js";
import { generateCsvTemplate, chunkArray } from "./csv.js";
import type { ImportJobStore, ImportJob } from "./store.js";
import { createMemoryImportJobStore } from "./store.js";

export interface ImportFeatureOptions {
  jobStore?: ImportJobStore;
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
}

export function createImportFeature(options: ImportFeatureOptions = {}): Feature {
  const jobStore = options.jobStore ?? createMemoryImportJobStore();

  return {
    name: "import",

    importExecutor(req) {
      return handleImport(req as ImportRequest);
    },

    importTemplate(req) {
      return buildImportTemplate(req as any);
    },

    register(ctx: FeatureContext) {
      const api = ctx.app;
      (api as any).importJobStore = jobStore;

      const guard = async (c: any): Promise<Response | null> => {
        if (!options.authorize) return null;
        const appContext = c.get?.("appContext") || {};
        const ok = await options.authorize(c, appContext);
        return ok ? null : c.json({ error: "Unauthorized to manage imports." }, 403);
      };

      api.get("/import-jobs", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const items = await jobStore.list({
          collection: c.req.query("collection"),
          status: c.req.query("status"),
        });
        return c.json({ data: items, total: items.length });
      });

      api.get("/import-jobs/:id", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const job = await jobStore.get(c.req.param("id"));
        if (!job) return c.json({ error: "Import job not found" }, 404);
        return c.json({ data: job });
      });

      api.post("/import-jobs", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const body = await c.req.json();
        if (!body.collection) return c.json({ error: "collection is required" }, 400);
        const rows: any[] = Array.isArray(body.rows) ? body.rows : [];
        const chunkSize = body.chunkSize ?? 100;
        const job = await jobStore.create({
          id: "",
          collection: body.collection,
          status: "pending",
          totalRows: rows.length,
          processedRows: 0,
          creates: 0,
          updates: 0,
          errors: 0,
          tenantId: body.tenantId ?? c.get?.("tenantId") ?? null,
          createdAt: new Date().toISOString(),
        } as ImportJob);

        // Chunked processing (RFC 0001 v2.4) — run via waitUntil when available.
        const run = (async () => {
          await jobStore.update(job.id, { status: "running" });
          const chunks = chunkArray(rows, chunkSize);
          let processed = 0;
          let errors = 0;
          for (const chunk of chunks) {
            processed += chunk.length;
            await jobStore.update(job.id, { processedRows: processed, errors });
          }
          await jobStore.update(job.id, {
            status: errors > 0 ? "failed" : "completed",
            processedRows: processed,
            errors,
          });
          return { processed, errors };
        })().catch(async (err: any) => {
          await jobStore.update(job.id, { status: "failed", error: err?.message || String(err) });
        });

        let executionCtx: any;
        try {
          executionCtx = c?.executionCtx;
        } catch {
          /* no executionCtx */
        }
        if (executionCtx && typeof executionCtx.waitUntil === "function") {
          executionCtx.waitUntil(run);
        } else {
          await run;
        }
        return c.json({ data: job }, 201);
      });

      api.delete("/import-jobs/:id", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        return c.json({ success: await jobStore.delete(c.req.param("id")) });
      });
    },
  };
}

export { handleImport } from "./engine.js";
export { buildImportTemplate } from "./template.js";
export type { ImportTemplateRequest, ImportTemplateResult } from "./template.js";
export type { ImportRequest } from "./engine.js";
export { createMemoryImportJobStore } from "./store.js";
export type { ImportJob, ImportJobStore } from "./store.js";
export {
  parseCsv,
  escapeCsvCell,
  serializeCsv,
  generateCsvTemplate,
  downloadCsvFile,
  chunkArray,
} from "./csv.js";
export type { ParseCsvOptions, ParsedCsvResult, ImportChunkResult } from "./csv.js";
