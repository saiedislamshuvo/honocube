/**
 * createImportPlugin — declarative import (defineImport descriptors).
 *
 * The resource declares data and rules; the descriptor declares the
 * file shape. This plugin:
 * - provides the kernel `importExecutor` seam (FK resolution + row
 *   writes through the shared write pipeline, same as batch),
 * - resolves each resource's flat sheet config from the descriptors,
 * - mounts workbook routes: template download, preview (dry-run),
 *   and run — sheets in order, parent first, child sheets linked by
 *   business key, dynamic/split columns expanded to child rows,
 *   foreign values resolved or pre-created when allowed.
 *
 * It owns no tables. Backend accepts JSON rows only; CSV/Excel
 * parsing is the client's job (`@honocube/import/ui`, parseWorkbook).
 */

import {
  defineJob,
  guardPluginApp,
  type ImportDefinition,
  type ImportReport,
  type ImportSheetConfig,
  type InternalPlugin,
  type JobDefinition,
  type Jobs,
  type PluginAuthorization,
  type PluginContext,
  type PluginResourceInfo,
} from "@honocube/contracts";
import { handleImport, type ImportRequest } from "./engine.js";
import {
  defineImport,
  importErrorsCsv,
  importTemplate,
  resourceRefName,
  sheetName,
  transformSheetRows,
} from "./define.js";
import { buildWorkbook } from "./xlsx.js";
import { serializeCsv } from "./csv.js";

export interface ImportPluginOptions extends PluginAuthorization {
  /** defineImport descriptors this plugin serves. */
  imports?: ImportDefinition[];
  /** Optional jobs client: `run` with `{ async: true }` enqueues instead. */
  jobs?: Jobs;
}

export interface ImportRunPayload {
  name: string;
  sheets: Record<string, Record<string, unknown>[]>;
  mode?: string;
}

export const IMPORT_RUN_JOB_NAME = "import.run";

const emptyReport = (): ImportReport => ({
  created: 0, updated: 0, unchanged: 0, skipped: 0,
  creates: [], updates: [], unchangedRows: [], skippedRows: [], errors: [],
});

export function createImportPlugin(options: ImportPluginOptions = {}): InternalPlugin & {
  importSheetFor(resourceName: string): ImportSheetConfig | undefined;
  runImport(c: any, payload: ImportRunPayload & { dryRun?: boolean }): Promise<any>;
} {
  const definitions = (options.imports ?? []).map((d) => defineImport(d));
  const byName = new Map(definitions.map((d) => [d.name, d]));
  let resources: Readonly<Record<string, PluginResourceInfo>> = {};

  const resourceInfo = (ref: string): PluginResourceInfo | undefined =>
    Object.values(resources).find((r) => r.name === ref || r.path === ref);

  const importSheetFor = (resourceName: string) => {
    for (const def of definitions) {
      const sheet = def.sheets.find((s) => resourceRefName(s.resource) === resourceName);
      if (sheet) return sheet;
    }
    return undefined;
  };

  async function runImport(c: any, payload: ImportRunPayload & { dryRun?: boolean }) {
    const definition = byName.get(payload.name);
    if (!definition) {
      return { status: 404, body: { error: `Unknown import '${payload.name}'.` } };
    }
    const dryRun = payload.dryRun === true;
    const sheetReports: Record<string, ImportReport> = {};
    const allErrors: any[] = [];

    const writeSheet = async (
      label: string,
      resourceName: string,
      sheet: ImportSheetConfig,
      rows: Record<string, unknown>[]
    ): Promise<ImportReport> => {
      const info = resourceInfo(resourceName);
      if (!info?.importRows) {
        const report = emptyReport();
        report.errors.push({
          index: 0, sheet: label, code: "IMPORT_RESOURCE_NOT_COMPOSED",
          message: `Resource '${resourceName}' is not composed in this app; sheet '${label}' cannot import.`,
        });
        return report;
      }
      const limit = sheet.maxRowsPerRequest ?? 100;
      const merged = emptyReport();
      for (let i = 0; i < Math.max(rows.length, 1); i += limit) {
        const chunk = rows.slice(i, i + limit);
        if (chunk.length === 0 && rows.length > 0) break;
        const report = await info.importRows(c, sheet, chunk, {
          dryRun, mode: payload.mode,
        });
        merged.created += report.created;
        merged.updated += report.updated;
        merged.unchanged += report.unchanged;
        merged.skipped += report.skipped ?? 0;
        merged.creates.push(...report.creates);
        merged.updates.push(...report.updates);
        merged.unchangedRows.push(...report.unchangedRows);
        merged.skippedRows.push(...(report.skippedRows ?? []));
        merged.errors.push(...report.errors.map((e: any) => ({
          ...e, index: e.index + i, sheet: label,
        })));
        if (rows.length === 0) break;
      }
      return merged;
    };

    for (const sheet of definition.sheets) {
      const label = sheetName(sheet);
      const resourceName = resourceRefName(sheet.resource);
      const rawRows = payload.sheets[label] ?? payload.sheets[resourceName] ?? [];
      const transformed = transformSheetRows(sheet, rawRows);

      for (const fc of transformed.foreignCreates) {
        if (dryRun) continue;
        await writeSheet(
          `${label} (foreign ${fc.resource})`,
          fc.resource,
          { resource: fc.resource, lookupBy: fc.by, modes: ["upsert", "create-only", "update-only"] },
          fc.values.map((v) => ({ [fc.by]: v }))
        );
      }

      const report = await writeSheet(label, resourceName, sheet, transformed.rows);
      sheetReports[label] = report;
      allErrors.push(...report.errors);

      for (const child of transformed.children) {
        const childLabel = `${label} -> ${child.resource}`;
        const childReport = await writeSheet(childLabel, child.resource, {
          resource: child.resource,
          lookupBy: child.lookupBy,
          modes: ["upsert", "create-only", "update-only"],
          foreignKeys: child.foreign,
        }, child.rows);
        sheetReports[childLabel] = childReport;
        allErrors.push(...childReport.errors);
      }
    }

    const totals = Object.values(sheetReports).reduce(
      (acc, r) => ({
        created: acc.created + r.created,
        updated: acc.updated + r.updated,
        unchanged: acc.unchanged + r.unchanged,
        skipped: acc.skipped + (r.skipped ?? 0),
      }),
      { created: 0, updated: 0, unchanged: 0, skipped: 0 }
    );
    return {
      status: 200,
      body: {
        success: true,
        results: {
          name: definition.name, dryRun, sheets: sheetReports,
          ...totals, errors: allErrors,
        },
      },
    };
  }

  const plugin: any = {
    name: "import",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/imports" }] },
    permissions: ["import:execute"],
    authorization: options,

    importExecutor(req: unknown) {
      return handleImport(req as ImportRequest);
    },
    importSheetFor,
    runImport,

    register(ctx: PluginContext) {
      resources = ctx.resources;
      for (const def of definitions) {
        for (const sheet of def.sheets) {
          const name = resourceRefName(sheet.resource);
          if (!resourceInfo(name)) {
            throw new Error(
              `defineImport '${def.name}' sheet '${sheetName(sheet)}' targets resource '${name}', ` +
              `which is not composed in this app.`
            );
          }
        }
      }
      const app = guardPluginApp(ctx.app, options, "import");

      app.get("/imports", async (c: any) =>
        c.json({ imports: definitions.map((d) => ({
          name: d.name,
          sheets: d.sheets.map((s) => ({ sheet: sheetName(s), resource: resourceRefName(s.resource) })),
        })) }));

      app.get("/imports/:name/template", async (c: any) => {
        const definition = byName.get(c.req.param("name"));
        if (!definition) return c.json({ error: "Unknown import." }, 404);
        const fields: Record<string, string[]> = {};
        for (const info of Object.values(resources)) fields[info.name] = info.fields ?? [];
        const template = importTemplate(definition, fields);
        const format = c.req.query("format") ?? "json";
        if (format === "xlsx") {
          const bytes = buildWorkbook(template.map((t) => ({
            name: t.sheet, headers: t.headers, rows: t.sample,
          })));
          return new Response(bytes as BodyInit, {
            headers: {
              "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              "content-disposition": `attachment; filename="${definition.name}-template.xlsx"`,
            },
          });
        }
        if (format === "csv") {
          const first = template[0]!;
          const csv = serializeCsv(first.headers, first.sample.map((r) =>
            Object.fromEntries(first.headers.map((h) => [h, String(r[h] ?? "")]))));
          return new Response(csv, {
            headers: {
              "content-type": "text/csv",
              "content-disposition": `attachment; filename="${definition.name}-template.csv"`,
            },
          });
        }
        return c.json({ name: definition.name, sheets: template });
      });

      const handleRun = (dryRun: boolean) => async (c: any) => {
        const definition = byName.get(c.req.param("name"));
        if (!definition) return c.json({ error: "Unknown import." }, 404);
        const body = await c.req.json().catch(() => null);
        if (!body || typeof body !== "object" || typeof body.sheets !== "object" || !body.sheets) {
          return c.json({ error: "Payload must be { sheets: { [sheetName]: rows[] }, mode?, async? }." }, 400);
        }
        if (!dryRun && body.async === true) {
          if (!options.jobs) {
            return c.json({ error: "Async import needs a jobs client: createImportPlugin({ jobs })." }, 501);
          }
          const result: any = await options.jobs.enqueue(
            importRunJobDefinition(),
            { name: definition.name, sheets: body.sheets, mode: body.mode },
            { idempotencyKey: body.idempotencyKey }
          );
          return c.json({ success: true, queued: true, jobId: result?.jobId ?? result?.id }, 202);
        }
        const { status, body: out } = await runImport(c, {
          name: definition.name, sheets: body.sheets, mode: body.mode, dryRun,
        });
        if (c.req.query("format") === "errors-csv" && out.results) {
          return new Response(importErrorsCsv(out.results.errors), {
            headers: { "content-type": "text/csv" },
          });
        }
        return c.json(out, status);
      };
      app.post("/imports/:name/preview", handleRun(true));
      app.post("/imports/:name/run", handleRun(false));
    },
  };
  return plugin;
}

/** Producer-side job definition for async workbook imports. */
export function importRunJobDefinition(): JobDefinition<ImportRunPayload, typeof IMPORT_RUN_JOB_NAME> {
  return defineJob<ImportRunPayload, typeof IMPORT_RUN_JOB_NAME>({
    name: IMPORT_RUN_JOB_NAME,
    description: "Run a defineImport workbook import in the background.",
    tenant: "required",
    retry: { maxAttempts: 3, initialDelayMs: 1000, maxDelayMs: 3_600_000, backoffMultiplier: 2, jitter: "none" },
  });
}

/**
 * Handler-side job definition. The developer supplies `makeContext`
 * returning a request-like context carrying the actor/tenant the
 * import should run as — the import then runs through the identical
 * pipeline as the HTTP routes.
 */
export function createImportRunJob(options: {
  plugin: { runImport(c: any, payload: ImportRunPayload & { dryRun?: boolean }): Promise<any> };
  makeContext: (payload: ImportRunPayload, jobCtx: any) => Promise<any> | any;
}): JobDefinition<ImportRunPayload, typeof IMPORT_RUN_JOB_NAME> {
  return defineJob<ImportRunPayload, typeof IMPORT_RUN_JOB_NAME>({
    name: IMPORT_RUN_JOB_NAME,
    description: "Run a defineImport workbook import in the background.",
    tenant: "required",
    retry: { maxAttempts: 3, initialDelayMs: 1000, maxDelayMs: 3_600_000, backoffMultiplier: 2, jitter: "none" },
    handler: async (payload, jobCtx) => {
      const c = await options.makeContext(payload, jobCtx);
      const { status, body } = await options.plugin.runImport(c, payload);
      if (status !== 200) throw new Error(body?.error ?? `Import '${payload.name}' failed.`);
    },
  });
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

export { defineImport } from "./define.js";
