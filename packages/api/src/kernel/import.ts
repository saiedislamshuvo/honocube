import { ApiError } from "../utils/errors.js";
import { projectSystemRecord } from "./project-system.js";
import { resolveAppContext } from "../policy/request-context.js";

/**
 * Mounts the single import route (epic #384 phase 6):
 * `POST /import { rows, dryRun?, mode? }`, opt-in via `methods: ["import"]`
 * plus an `import` config. Preview is `dryRun: true` on the same route —
 * there are no separate preview/execute endpoints. Execution is delegated
 * to a registered import plugin (the kernel's `importExecutor` seam),
 * which receives the kernel-owned context — including the shared write
 * pipeline every import row runs through — rather than faking import work
 * here.
 *
 * Listing `"import"` without installing an import plugin is a startup
 * failure, validated when the API is composed (`defineApi`, see
 * http/api-builder.ts): a silently-404ing or 501ing import route in
 * production is a configuration bug, not a runtime condition.
 */
export function mountImportRoutes(app: any, deps: any) {
  const {
    config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, buildConstraintConditions, writePipeline,
    emitEvent, invalidateCache, versionControl, methods, finalize,
  } = deps;

  if (!config.import || !methods.has("import")) {
    return;
  }

  // Import execution lives in @honocube/import (RFC 0003 Phase 3.7): the
  // kernel keeps only this thin route and hands the plugin everything
  // kernel-owned (adapters, transactions, tenancy, search sync).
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

  const importCtx = (c: any) => ({
    c,
    config,
    getAdapter,
    // Shared request snapshot: import rows see the same appContext the
    // route resolved, however many times the executor asks.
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
    // Result projection (H10) is kernel-owned policy: the HTTP response
    // rows are projected for the caller (hidden/FLAC via finalize); the
    // import event payload is projected for the system audience, so a
    // field only the importer may read never reaches subscribers.
    projectResult: async (row: any, appContext: any, tenancy: any, audience: "caller" | "system") =>
      audience === "system"
        ? projectSystemRecord(config, row)
        : finalize(row, appContext, config, c, "detail", tenancy),
  });

  app.post("/import", async (c: any) => {
    const plugin = findImportPlugin();
    if (!plugin?.importExecutor) {
      // Standalone resource (never composed via defineApi, where this is a
      // startup error): keep the explicit 501 instead of a silent 404.
      throw new ApiError(
        501,
        "NO_IMPORT_EXECUTOR",
        "Import requires an import plugin (e.g. createImportPlugin from @honocube/import)."
      );
    }
    return plugin.importExecutor(importCtx(c) as any);
  });
}

/**
 * Startup validation (epic #384 phase 6): a resource that opts into
 * `"import"` (with an `import` config) must have an import plugin
 * installed, otherwise composing the API throws instead of serving a
 * broken route. Called from `defineApi` once plugins are attached.
 */
export function assertImportPluginInstalled(config: any, plugins: any[]): void {
  const methods: string[] = Array.isArray(config?.methods) ? config.methods : [];
  if (!methods.includes("import") || !config?.import) return;
  const installed = [...plugins, ...((config.plugins as any[] | undefined) ?? [])]
    .some((f) => typeof f?.importExecutor === "function");
  if (!installed) {
    throw new Error(
      `Resource '${config.name}' enables the "import" method but no import plugin is installed. ` +
        `Add createImportPlugin() from @honocube/import to createApp/defineApi plugins, or remove "import" from methods.`
    );
  }
}
