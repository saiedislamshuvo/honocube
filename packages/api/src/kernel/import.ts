import { ApiError } from "../utils/errors.js";
import { syncVirtualTableRecord } from "../search/engine.js";
import { resolveValidators } from "../core/validation.js";

/**
 * Mounts the import preview/execute/template routes. Execution is delegated to
 * a registered import feature (the kernel's `importExecutor` seam), which
 * receives the full kernel-owned context (adapters, transactions, tenancy,
 * validation, search sync) rather than faking import work here.
 */
export function mountImportRoutes(app: any, deps: any) {
  const {
    config, globalConfig, getAdapter, checkRateLimit, checkAccess,
    resolveTenancyContext, buildConstraintConditions, runTransaction,
    sanitizeWritePayload, emitEvent, generateSeriesNumber, getTimestampFields,
    invalidateCache, occFailedError, resolveStrategy, syncRelations,
    validateWith, versionControl, methods,
  } = deps;

  if (!config.import || !(methods.has("import-preview") || methods.has("import-execute") || methods.has("import-template"))) {
    return;
  }

  // Import execution lives in @honocube/import (RFC 0003 Phase 3.7): the
  // kernel keeps only these thin routes and hands the feature everything
  // kernel-owned (adapters, transactions, tenancy, search sync).
  const findImportFeature = (): any => {
    const all = new Set([
      ...((globalConfig?.features as any[] | undefined) ?? []),
      ...(((config as any).features as any[] | undefined) ?? []),
    ]);
    for (const f of all) {
      if (typeof f.importExecutor === "function") return f;
    }
    return undefined;
  };

  const importCtx = (c: any, isPreview: boolean) => ({
    c,
    isPreview,
    config,
    getAdapter,
    getContext: async (cc: any) =>
      (globalConfig?.getContext ? await globalConfig.getContext(cc) : {}) as any,
    checkRateLimit: (cc: any, appContext: any) => checkRateLimit(cc, appContext),
    checkAccess,
    resolveTenancy: (cc: any, appContext: any, adapter: any) =>
      resolveTenancyContext(cc, appContext, adapter),
    runTransaction: (cc: any, fn: any) => runTransaction(cc, fn),
    sanitizeWritePayload,
    resolveValidators,
    buildConstraintConditions,
    emitEvent,
    generateSeriesNumber,
    getTimestampFields,
    invalidateCache,
    occFailedError,
    resolveStrategy,
    syncRelations,
    validateWith,
    versionControl,
    syncSearch: async (action: any, record: any, tx: any) => {
      if (config.search?.virtualTable?.sync === "hooks") {
        await syncVirtualTableRecord(
          action,
          record,
          config.search.virtualTable,
          (config.search.fields || []) as string[],
          tx
        );
      }
    },
    ApiError,
  });

  const handleImport = async (c: any, isPreview: boolean) => {
    const feature = findImportFeature();
    if (!feature?.importExecutor) {
      throw new ApiError(
        501,
        "NO_IMPORT_EXECUTOR",
        "Import requires an import feature (e.g. createImportFeature from @honocube/import)."
      );
    }
    return feature.importExecutor(importCtx(c, isPreview) as any);
  };

  if (methods.has("import-preview")) {
    app.post("/import/preview", (c: any) => handleImport(c, true));
  }
  if (methods.has("import-execute")) {
    app.post("/import/execute", (c: any) => handleImport(c, false));
  }
  if (methods.has("import-preview") || methods.has("import-execute") || methods.has("import-template")) {
    app.get("/import/template", async (c: any) => {
      const feature = findImportFeature();
      if (!feature?.importTemplate) {
        throw new ApiError(
          501,
          "NO_IMPORT_EXECUTOR",
          "Import templates require an import feature (e.g. createImportFeature from @honocube/import)."
        );
      }
      const result = await feature.importTemplate({
        c,
        config,
        format: c.req.query("format") || "csv",
        withSample: c.req.query("sample") !== "false",
        getAdapter,
        getContext: async (cc: any) =>
          (globalConfig?.getContext ? await globalConfig.getContext(cc) : {}) as any,
        checkRateLimit: (cc: any, appContext: any) => checkRateLimit(cc, appContext),
        checkAccess,
        getTimestampFields,
        versionControl,
        methods,
        ApiError,
      } as any);

      if (result?.kind === "json") {
        return c.json({ fields: result.fields, sample: result.sample });
      }
      return c.text(result.csv, 200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${result.filename}"`,
      });
    });
  }
}
