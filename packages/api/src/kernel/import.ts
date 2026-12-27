import { ApiError } from "../utils/errors.js";
import { projectSystemRecord } from "./project-system.js";
import { resolveAppContext } from "../policy/request-context.js";

/**
 * Import execution seam. Import configuration does NOT live on the
 * resource: the developer declares `defineImport` descriptors and
 * passes them to `createImportPlugin({ imports })`. The kernel keeps
 * only this thin surface:
 *
 * - `POST /import { rows, dryRun?, mode? }` on a resource that opts
 *   into `methods: ["import"]` — the flat single-sheet route. Its
 *   sheet config is resolved from the import plugin's descriptors by
 *   resource name.
 * - An `importRows` service (attached to the resource app, surfaced
 *   to plugins as `PluginResourceInfo.importRows`) that the import
 *   plugin's workbook routes call per sheet. Same executor, same
 *   shared write pipeline as batch — never HTTP self-calls.
 *
 * Execution is delegated to a registered import plugin (the kernel's
 * `importExecutor` seam), which receives the kernel-owned context.
 * Selecting `"import"` without installing an import plugin is a
 * startup failure when the API is composed (`defineApi`).
 */
export function mountImportRoutes(app: any, deps: any) {
  const {
    config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, buildConstraintConditions, writePipeline,
    emitEvent, invalidateCache, versionControl, methods, finalize,
  } = deps;

  if ((config as any).import !== undefined) {
    throw new Error(
      `Resource '${config.name}' sets an \`import\` config. Import configuration moved out of the resource: ` +
        `declare defineImport({ name, sheets: [{ resource: "${config.name}", ... }] }) from @honocube/import ` +
        `and pass it to createImportPlugin({ imports: [...] }).`
    );
  }

  const findImportPlugin = (): any => {
    const all = new Set([
      ...((globalConfig?.plugins as any[] | undefined) ?? []),
      ...(((config as any).plugins as any[] | undefined) ?? []),
    ]);
    for (const f of all) {
      if (typeof f.importExecutor === "function") return f;
    }
    return undefined;
  };

  const importCtx = (c: any, sheet: any, payload: any) => ({
    c,
    config,
    sheet,
    payload,
    getAdapter,
    getContext: async (cc: any) =>
      (getContext ? await getContext(cc) : await resolveAppContext(cc, globalConfig)) as any,
    checkRateLimit: (cc: any, appContext: any) => checkRateLimit(cc, appContext),
    checkAccess,
    resolveTenancy: (cc: any, appContext: any, adapter: any) =>
      resolveTenancyContext(cc, appContext, adapter),
    buildConstraintConditions,
    writePipeline,
    emitEvent,
    invalidateCache,
    versionControl,
    ApiError,
    projectResult: async (row: any, appContext: any, tenancy: any, audience: "caller" | "system") =>
      audience === "system"
        ? projectSystemRecord(config, row)
        : finalize(row, appContext, config, c, "detail", tenancy),
  });

  const execute = async (c: any, sheet: any, payload: any) => {
    const plugin = findImportPlugin();
    if (!plugin?.importExecutor) {
      throw new ApiError(
        501,
        "NO_IMPORT_EXECUTOR",
        "Import requires an import plugin (createImportPlugin from @honocube/import)."
      );
    }
    const resolvedSheet = sheet ?? plugin.importSheetFor?.(config.name);
    if (!resolvedSheet) {
      throw new ApiError(
        501,
        "NO_IMPORT_DEFINITION",
        `No defineImport sheet targets resource '${config.name}'. ` +
          `Declare defineImport({ name, sheets: [{ resource: "${config.name}", lookupBy: ... }] }) ` +
          `and pass it to createImportPlugin({ imports: [...] }).`
      );
    }
    return plugin.importExecutor(importCtx(c, resolvedSheet, payload) as any);
  };

  // Service seam for the import plugin's workbook orchestration.
  const importRows = async (
    c: any,
    sheet: any,
    rows: Record<string, unknown>[],
    options: { dryRun?: boolean; mode?: string } = {}
  ) => {
    const res: any = await execute(c, sheet, {
      rows,
      dryRun: options.dryRun === true,
      ...(options.mode ? { mode: options.mode } : {}),
    });
    const body = await res.clone().json().catch(() => null);
    if (!body?.results) {
      throw new ApiError(500, "IMPORT_FAILED", `Import into '${config.name}' returned no report.`);
    }
    return body.results;
  };

  if (methods.has("import")) {
    app.post("/import", async (c: any) => {
      const payload = await c.req.json().catch(() => null);
      return execute(c, undefined, payload);
    });
  }

  return { importRows };
}

/**
 * Startup validation: a resource that opts into `"import"` must have
 * an import plugin installed, otherwise composing the API throws.
 */
export function assertImportPluginInstalled(config: any, plugins: any[]): void {
  const methods: string[] = Array.isArray(config?.methods) ? config.methods : [];
  if (!methods.includes("import")) return;
  const installed = [...plugins, ...((config.plugins as any[] | undefined) ?? [])]
    .some((f) => typeof f?.importExecutor === "function");
  if (!installed) {
    throw new Error(
      `Resource '${config.name}' enables the "import" method but no import plugin is installed. ` +
        `Add createImportPlugin({ imports: [...] }) from @honocube/import to createApp/defineApi plugins, or remove "import" from methods.`
    );
  }
}
