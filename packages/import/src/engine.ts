
/**
 * The import executor — foreign-key resolution, validation, and row writes.
 * Moved from the kernel factory (RFC 0003 Phase 3.7). Everything the kernel
 * owns (adapters, transactions, tenancy, audit/search hooks) arrives through
 * the ImportRequest context — the engine holds no global state.
 */

export interface ImportRequest {
  c: any;
  config: any;
  /** Sheet config from the defineImport descriptor (not the resource). */
  sheet: any;
  /** Pre-parsed payload from the workbook orchestration; else read from request. */
  payload?: any;
  getAdapter: (c: any) => any;
  getContext: (c: any) => Promise<any> | any;
  checkRateLimit: (c: any, appContext: any) => Promise<void> | void;
  checkAccess: (appContext: any, action: string) => Promise<void> | void;
  resolveTenancy: (c: any, appContext: any, adapter: any) => Promise<any> | any;
  buildConstraintConditions: (appContext: any, adapter: any, tenantCondition?: any) => any[];
  /**
   * The kernel's shared write pipeline (epic #384 phase 3). Each import
   * row is one unit executed with partial atomicity; preview is a dry
   * run. Authorize/FLAC/workflow/validator/re-sanitization/relations/
   * audit/outbox/search all run inside it, identical to single writes.
   */
  writePipeline: {
    executeWrites: (ctx: any, units: any[], options?: any) => Promise<{ written: any[]; outcomes: any[] }>;
  };
  emitEvent?: (...args: any[]) => any;
  /**
   * Kernel-owned result projection (H10): shapes a result row for the
   * caller (HTTP response) or the system audience (import event).
   * Optional for executor contexts from older kernels — the engine then
   * falls back to stripping hidden/FLAC-restricted fields itself.
   */
  projectResult?: (
    row: any, appContext: any, tenancy: any, audience: "caller" | "system"
  ) => Promise<any> | any;
  invalidateCache?: (...args: any[]) => any;
  versionControl: any;
  /** ApiError constructor from the kernel — same envelope semantics. */
  ApiError: any;
}

    export async function handleImport(req: ImportRequest): Promise<any> {
  const {
    c, config, sheet, payload: presetPayload, getAdapter, getContext, checkRateLimit,
    checkAccess, resolveTenancy, buildConstraintConditions, writePipeline,
    emitEvent, invalidateCache, versionControl, ApiError, projectResult,
  } = req as any;

      // Fallback projection when the kernel supplies no projector:
      // hidden fields and FLAC-restricted fields (read rule not literally
      // true) are stripped for every audience — stricter than caller
      // projection, never looser.
      const projectRow = async (row: any, tenancy: any, audience: "caller" | "system") => {
        if (projectResult) return projectResult(row, appContext, tenancy, audience);
        if (!row || typeof row !== "object") return row;
        const out = { ...row };
        for (const field of (config.hidden ?? []) as string[]) delete out[field];
        for (const field of (config.writeOnly ?? []) as string[]) delete out[field];
        for (const [field, rule] of Object.entries((config.fields ?? {}) as Record<string, any>)) {
          if (rule?.read !== undefined && rule.read !== true) delete out[field];
        }
        return out;
      };
      const adapter = getAdapter(c);
      const appContext = (await getContext(c)) as any;
      await checkRateLimit(c, appContext);
      // One permission for the single import route — dryRun included
      // (epic #384 phase 6): a preview reveals which rows would create,
      // update, or conflict, so it is not a lesser operation.
      await checkAccess(appContext, "import");

      const tenancy = await resolveTenancy(c, appContext, adapter);

      // Single JSON route: POST /import { rows, dryRun?, mode? }. CSV/file
      // parsing is the client's job; the kernel accepts JSON only.
      const payload = presetPayload ?? await c.req.json().catch(() => null);
      if (!payload || typeof payload !== "object" || Array.isArray(payload) || !Array.isArray(payload.rows)) {
        throw new ApiError(400, "INVALID_PAYLOAD", "Import payload must be a JSON object: { rows: [...], dryRun?: boolean, mode?: 'upsert' | 'create-only' | 'update-only' }.");
      }
      let body = payload.rows;
      const dryRun = payload.dryRun === true;
      const mode = payload.mode ?? "upsert";
      const allowedModes: string[] = sheet?.modes ?? ["upsert"];
      if (!["upsert", "create-only", "update-only"].includes(mode) || !allowedModes.includes(mode)) {
        throw new ApiError(400, "IMPORT_MODE_NOT_ALLOWED",
          `Import mode '${mode}' is not allowed for '${config.name}'. Allowed modes: ${allowedModes.join(", ")}.`,
          { mode, allowedModes });
      }

      // The payload is not truncated: a partial import that looks like a
      // complete one is worse than a refused request. The caller is told
      // how many rows it sent and the limit it has to chunk them by.
      const maxRows = sheet?.maxRowsPerRequest ?? 100;
      if (body.length > maxRows) {
        throw new ApiError(
          400,
          "INVALID_PAYLOAD",
          `Import payload has ${body.length} rows, but the limit for '${config.name}' is ${maxRows}. Send the rows in chunks of ${maxRows} or fewer.`,
          { rows: body.length, limit: maxRows }
        );
      }

      // Partial-success report: counts, the row payloads behind them
      // (preview UIs), and structured per-row errors.
      const results: any = {
        created: 0,
        updated: 0,
        unchanged: 0,
        skipped: 0,
        creates: [] as any[],
        updates: [] as any[],
        unchangedRows: [] as any[],
        skippedRows: [] as any[],
        errors: [] as any[]
      };
      // System-projected row results for the import event (H10), filled
      // alongside the caller-projected results below.
      const eventRows = { creates: [] as any[], updates: [] as any[], unchangedRows: [] as any[] };

      await (async (tx: any) => {
        // 1. Hook — never in dryRun: a preview must be side-effect free,
        // and hooks may write.
        if (config.hooks?.beforeImport && !dryRun) {
          const hooked = await config.hooks.beforeImport(body, c, tx, appContext, { dryRun, mode });
          if (hooked) body = hooked;
        }

        if (body.length === 0) return;

        // 1.5 Declarative Foreign Key Resolution Engine
        interface FKRule {
          sourceField: string;
          targetField: string;
          table: any;
          lookupField: string;
          referenceKey: string;
          /**
           * Declared global (`tenancy: false` on the explicit FK config
           * or on the matching relations.one entry): the target has no
           * tenant column and resolution is unscoped. Otherwise, under
           * active tenancy, resolution is scoped to the strict write
           * tenant.
           */
          global: boolean;
        }
        const fkRules: FKRule[] = [];
        if (sheet?.foreignKeys) {
          for (const [srcKey, def] of Object.entries((sheet.foreignKeys as Record<string, any>) || {})) {
            if (def.table) {
              const targetCols = adapter.getColumns(def.table as any) as Record<string, any>;
              const lookupField = def.lookupField || (targetCols.name ? "name" : (targetCols.title ? "title" : (targetCols.slug ? "slug" : "id")));
              const targetField = def.targetField || srcKey;
              const matchingRelation = (config.relations?.one ?? []).find(
                (rel: any) => rel.name === srcKey || rel.foreignKey === targetField
              );
              fkRules.push({
                sourceField: srcKey,
                targetField,
                table: def.table,
                lookupField,
                referenceKey: def.referenceKey || "id",
                global: def.tenancy === false || matchingRelation?.tenancy === false,
              });
            }
          }
        }
        if (config.relations?.one) {
          for (const rel of config.relations.one) {
            if (!fkRules.some(r => r.sourceField === rel.name || r.targetField === rel.foreignKey)) {
              const targetCols = adapter.getColumns(rel.table as any) as Record<string, any>;
              let lookupField = "name";
              const searchFirst = rel.search?.[0];
              if (!targetCols.name) {
                if (searchFirst && targetCols[searchFirst]) {
                  lookupField = searchFirst;
                } else if (targetCols.title) {
                  lookupField = "title";
                } else if (targetCols.slug) {
                  lookupField = "slug";
                } else if (targetCols.email) {
                  lookupField = "email";
                } else {
                  lookupField = Object.keys(targetCols).find(k => k !== "id" && !k.endsWith("At") && !k.endsWith("_at")) || "id";
                }
              }
              fkRules.push({
                sourceField: rel.name,
                targetField: rel.foreignKey,
                table: rel.table,
                lookupField,
                referenceKey: rel.referenceKey || "id",
                global: rel.tenancy === false,
              });
            }
          }
        }

        const rowFkErrors = new Map<number, string>();
        for (const rule of fkRules) {
          const valuesToResolve = new Set<any>();
          for (let i = 0; i < body.length; i++) {
            const row = body[i];
            const srcVal = row[rule.sourceField];
            if (srcVal !== undefined && srcVal !== null && srcVal !== "") {
              valuesToResolve.add(srcVal);
            } else if (rule.sourceField !== rule.targetField) {
              const tgtVal = row[rule.targetField];
                      if (tgtVal !== undefined && tgtVal !== null && (typeof tgtVal === "number" || (typeof tgtVal === "string" && tgtVal.trim() !== ""))) {
                valuesToResolve.add(tgtVal);
              }
            }
          }

          if (valuesToResolve.size > 0) {
            const valArray = Array.from(valuesToResolve);
            const targetCols = adapter.getColumns(rule.table as any) as any;
            const lCol = targetCols[rule.lookupField];
            const valueForRow = (row: any) => {
              const srcVal = row[rule.sourceField];
              const tgtVal = row[rule.targetField];
              return (srcVal !== undefined && srcVal !== null && srcVal !== "")
                ? srcVal
                : (rule.sourceField !== rule.targetField && tgtVal !== undefined && tgtVal !== null && (typeof tgtVal === "number" || (typeof tgtVal === "string" && tgtVal.trim() !== "")))
                  ? tgtVal
                  : undefined;
            };
            // Collapsed error (H10): never echo the probed value — the
            // lookup may be probing another tenant's emails/names.
            const failRow = (i: number) =>
              rowFkErrors.set(i, `Foreign key resolution failed for '${rule.sourceField}'.`);

            // Tenant scoping: a non-global target under active,
            // non-bypassed tenancy resolves only inside the caller's
            // strict write tenant(s) — never the hierarchy-expanded
            // readable set, so a parent tenant's row cannot be linked
            // from a subsidiary import. Bypass, no tenancy, and
            // declared-global targets resolve exactly as before.
            const scoped = !rule.global && tenancy?.isTenancyActive && !tenancy.isBypassed;
            const writeTenants: any[] = scoped
              ? (Array.isArray(tenancy.tenantVal) ? tenancy.tenantVal : [tenancy.tenantVal])
                  .filter((v: any) => v !== undefined && v !== null && v !== "")
              : [];
            const tenantField = tenancy?.tenantField || "tenantId";

            if (scoped && (!targetCols[tenantField] || writeTenants.length === 0)) {
              // Fail closed: a tenanted target without the tenant
              // column (or no resolvable write tenant) must not fall
              // back to an unscoped lookup. Declare `tenancy: false`
              // on the FK config / relation if the target is global.
              for (let i = 0; i < body.length; i++) {
                if (valueForRow(body[i]) !== undefined) failRow(i);
              }
            } else if (lCol) {
              const targetRecords = await adapter.findMany(rule.table, {
                where: (tCols: any, ops: any) => {
                  const terms = valArray.flatMap((v) => [
                    ops.eq(tCols[rule.lookupField], v),
                    ops.eq(tCols[rule.referenceKey], v),
                  ]);
                  const lookup = terms.length === 1 ? terms[0] : ops.or(...terms);
                  if (!scoped) return lookup;
                  const tenantPredicate = writeTenants.length === 1
                    ? ops.eq(tCols[tenantField], writeTenants[0])
                    : ops.inArray(tCols[tenantField], writeTenants);
                  return ops.and(tenantPredicate, lookup);
                },
              });

              const lookupMap = new Map<any, any>();
              // Within scope, a key matching several distinct targets
              // (duplicate names, or a name colliding with another
              // row's reference) is ambiguous: it must fail collapsed
              // instead of silently resolving to whichever row the map
              // overwrote last. Unscoped resolution is unchanged.
              const ambiguousKeys = new Set<string>();
              const referenceByKey = new Map<string, string>();
              for (const tr of targetRecords) {
                for (const key of [tr[rule.lookupField], tr[rule.referenceKey]]) {
                  if (scoped && key !== undefined && key !== null) {
                    const normalized = String(key);
                    const reference = String(tr[rule.referenceKey]);
                    const seen = referenceByKey.get(normalized);
                    if (seen !== undefined && seen !== reference) {
                      ambiguousKeys.add(normalized);
                    } else {
                      referenceByKey.set(normalized, reference);
                    }
                  }
                  lookupMap.set(key, tr[rule.referenceKey]);
                  lookupMap.set(String(key), tr[rule.referenceKey]);
                }
              }

              for (let i = 0; i < body.length; i++) {
                const row = body[i];
                const valToLookup = valueForRow(row);

                if (valToLookup !== undefined) {
                  const resolved = ambiguousKeys.has(String(valToLookup))
                    ? undefined
                    : lookupMap.get(valToLookup) ?? lookupMap.get(String(valToLookup));
                  if (resolved !== undefined) {
                    row[rule.targetField] = resolved;
                    if (rule.sourceField !== rule.targetField) {
                      delete row[rule.sourceField];
                    }
                  } else {
                    failRow(i);
                  }
                }
              }
            }
          }
        }

        // 2. Fetch Existing (The Batch Lookup)
        const cols = adapter.getColumns(config.table as any) as any;
        const ops = adapter.getOperators();
        let existingRecords: any[] = [];
        let visibleRecords: any[] = [];
        
        // We do a pre-check to see if ANY rows have valid lookup keys.
        // If not, we skip the DB query entirely to prevent full table scans.
        const hasValidKeys = body.some((row: any) => {
           const lookupConfig = sheet.lookupBy;
           if (typeof lookupConfig === 'string') return row[lookupConfig] !== undefined;
           if (Array.isArray(lookupConfig) && typeof lookupConfig[0] === 'string') return !(lookupConfig as string[]).some(k => row[k] === undefined);
           if (Array.isArray(lookupConfig) && Array.isArray(lookupConfig[0])) return (lookupConfig as string[][]).some(keys => !keys.some(k => row[k] === undefined));
           return false;
        });

        // The soft-delete filter and the row-level scope — the same two
        // filters the read paths apply. A row that does not match them is not
        // the caller's to write.
        const constraintConditions = buildConstraintConditions(appContext, adapter, tenancy.writeTenantCondition || tenancy.tenantCondition);

        // The conditions that match the lookup keys of the payload.
        const buildLookupConditions = (cCols: any, ops: any) => {
           return body.map((row: any) => {
              const lookupConfig = sheet.lookupBy;
              if (typeof lookupConfig === 'string') {
                 if (row[lookupConfig] === undefined) return null;
                 return ops.eq(cCols[lookupConfig], row[lookupConfig]);
              } else if (Array.isArray(lookupConfig) && typeof lookupConfig[0] === 'string') {
                 if ((lookupConfig as string[]).some(k => row[k] === undefined)) return null;
                 return ops.and(...(lookupConfig as string[]).map(k => ops.eq(cCols[k], row[k])));
              } else if (Array.isArray(lookupConfig) && Array.isArray(lookupConfig[0])) {
                 const orConds = (lookupConfig as string[][]).map(keys => {
                     if (keys.some(k => row[k] === undefined)) return null;
                     return ops.and(...keys.map(k => ops.eq(cCols[k], row[k])));
                 }).filter(Boolean);
                 if (orConds.length === 0) return null;
                 return ops.or(...orConds);
              }
              return null;
           }).filter(Boolean);
        };

        if (hasValidKeys) {
           existingRecords = await adapter.findMany(config.table, {
             where: (cCols: any, ops: any) => {
                const rowConditions = buildLookupConditions(cCols, ops);

                return rowConditions.length > 1 ? ops.or(...rowConditions) : rowConditions[0];
             }
           });

           // The same lookup with the soft-delete filter and the row-level
           // scope applied: the rows this caller may write. A row that is in
           // the lookup but not in here matched a key the caller may not
           // touch.
           if (constraintConditions.length > 0) {
              visibleRecords = await adapter.findMany(config.table, {
                where: (cCols: any, ops: any) => {
                   const rowConditions = buildLookupConditions(cCols, ops);
                   const lookup = rowConditions.length > 1 ? ops.or(...rowConditions) : rowConditions[0];

                   return ops.and(lookup, ops.and(...constraintConditions));
                }
              });
           } else {
              visibleRecords = existingRecords;
           }
        }

        const matchesLookup = (er: any, row: any) => {
           const lookupConfig = sheet.lookupBy;
           if (typeof lookupConfig === 'string') {
              return er[lookupConfig] === row[lookupConfig];
           } else if (Array.isArray(lookupConfig) && typeof lookupConfig[0] === 'string') {
              return (lookupConfig as string[]).every(k => er[k] === row[k]);
           } else if (Array.isArray(lookupConfig) && Array.isArray(lookupConfig[0])) {
              return (lookupConfig as string[][]).some(keys => keys.every(k => er[k] === row[k]));
           }
           return false;
        };

        // The record the import row updates: one the caller may write.
        const findExisting = (row: any) => {
           return visibleRecords.find(er => matchesLookup(er, row));
        };

        // A record the import row matched but may not write — it belongs to
        // somebody else, or it has been soft-deleted.
        const visibleIds = new Set(visibleRecords.map((v: any) => v.id));
        const findForbidden = (row: any) => {
           return existingRecords.find(er => !visibleIds.has(er.id) && matchesLookup(er, row));
        };

        // Each row becomes one write-pipeline unit. FK/forbidden rows are
        // pre-classified errors; every other row runs the identical
        // prepare/write/effects sequence as a single create/update, in
        // its own transaction (partial atomicity), or prepare-only in
        // preview (dry run: no writes, no naming consumption, no effects).
        // Duplicate lookup keys inside one payload: the first row wins,
        // later rows with the same identity are row errors — silently
        // applying both would make the result order-dependent.
        const lookupKeyOf = (row: any): string | null => {
           const lookupConfig = sheet.lookupBy;
           const alternatives: string[][] = typeof lookupConfig === 'string'
              ? [[lookupConfig]]
              : Array.isArray(lookupConfig) && Array.isArray(lookupConfig[0])
                 ? (lookupConfig as string[][])
                 : [lookupConfig as string[]];
           for (const keys of alternatives) {
              if (keys.every(k => row[k] !== undefined && row[k] !== null)) {
                 return keys.map(k => `${k}=${JSON.stringify(row[k])}`).join("&");
              }
           }
           return null;
        };
        const seenLookupKeys = new Map<string, number>();

        const units: any[] = [];
        const preErrors = new Map<number, { code: string; message: string; field?: string }>();
        for (let i = 0; i < body.length; i++) {
           if (rowFkErrors.has(i)) {
              preErrors.set(i, { code: "FK_RESOLUTION_FAILED", message: rowFkErrors.get(i)! });
              continue;
           }
           const rawRow = body[i];
           const lookupKey = lookupKeyOf(rawRow);
           if (lookupKey !== null) {
              const firstIndex = seenLookupKeys.get(lookupKey);
              if (firstIndex !== undefined) {
                 preErrors.set(i, {
                    code: "DUPLICATE_IMPORT_KEY",
                    message: `Duplicate import key in payload (first seen at row ${firstIndex}).`,
                 });
                 continue;
              }
              seenLookupKeys.set(lookupKey, i);
           }
           const existing = findExisting(rawRow);
           if (!existing) {
              const forbidden = findForbidden(rawRow);
              if (forbidden) {
                 // Collapsed error (H10): a matched-but-not-writable row
                 // (another tenant's, out of scope, or trashed) answers
                 // exactly like the mode's ordinary match outcome, so the
                 // import route is not an existence/trashed-state oracle
                 // for lookup keys the caller cannot see.
                 preErrors.set(i, mode === "update-only"
                    ? { code: "IMPORT_NOT_FOUND", message: "Row matches no existing record but mode is update-only." }
                    : mode === "create-only"
                       ? { code: "IMPORT_ALREADY_EXISTS", message: "Row matches an existing record but mode is create-only." }
                       : { code: "IMPORT_CONFLICT", message: "Row could not be imported." });
                 continue;
              }
           }
           // Mode enforcement is per-row: a create-only row that matches an
           // existing record (or update-only row that matches none) errors
           // without rolling back its siblings.
           if (mode === "create-only" && existing) {
              preErrors.set(i, { code: "IMPORT_ALREADY_EXISTS", message: "Row matches an existing record but mode is create-only." });
              continue;
           }
           if (mode === "update-only" && !existing) {
              preErrors.set(i, { code: "IMPORT_NOT_FOUND", message: "Row matches no existing record but mode is update-only." });
              continue;
           }
           // Conditional update: existing records not matching updateWhen
           // are skipped (reported, not errors) — e.g. only draft work
           // orders may be overwritten by an import.
           if (existing && sheet?.updateWhen && !Object.entries(sheet.updateWhen).every(
              ([k, v]) => existing[k] === v)) {
              preErrors.set(i, { code: "IMPORT_SKIPPED", message: "Existing record does not match updateWhen; skipped." });
              continue;
           }
           const isUpdate = !!existing;
           // Protected fields are never overwritten on update.
           if (isUpdate && Array.isArray(sheet?.protect)) {
              for (const f of sheet.protect) delete rawRow[f];
           }
           const hasRelations = !!config.relations && [
              ...(config.relations.many || []),
              ...(config.relations.pivots || [])
           ].some((r: any) => rawRow[r.name] !== undefined);
           const predicate = isUpdate
              ? (constraintConditions.length > 0
                  ? ops.and(ops.eq(cols.id, existing.id), ops.and(...constraintConditions))
                  : ops.eq(cols.id, existing.id))
              : undefined;
           units.push({
              kind: isUpdate ? "update" : "create",
              source: "import",
              index: i,
              id: existing?.id,
              existing,
              data: { ...rawRow },
              relationsData: rawRow,
              predicate,
              detectUnchanged: sheet?.skipUnchanged !== false,
              hasRelations,
              requireVersion: Boolean(versionControl && isUpdate),
              beforeHook: isUpdate
                 ? (config.hooks?.beforeUpdate
                     ? async (tx: any, stmts: any[], data: any) => config.hooks.beforeUpdate(existing.id, data, c, tx, appContext, stmts)
                     : undefined)
                 : (config.hooks?.beforeCreate
                     ? async (tx: any, stmts: any[], data: any) => config.hooks.beforeCreate(data, c, tx, appContext, stmts)
                     : undefined),
              afterHook: isUpdate
                 ? (config.hooks?.afterUpdate
                     ? async (tx: any, record: any) => config.hooks.afterUpdate(record, c, tx, appContext)
                     : undefined)
                 : (config.hooks?.afterCreate
                     ? async (tx: any, record: any) => config.hooks.afterCreate(record, c, tx, appContext)
                     : undefined),
           });
        }

        const importSeriesTracker = new Map<string, number>();
        const { outcomes } = await writePipeline.executeWrites(
           { c, appContext, adapter, tenancy },
           units,
           {
              atomicity: "partial",
              dryRun,
              event: false, // one import-level event below
              invalidateCache: false,
              seriesTracker: importSeriesTracker,
           }
        );

        const outcomeByIndex = new Map(outcomes.map((o: any) => [o.unit.index, o]));
        // Event rows are built from the same raw unit data, projected
        // for the system audience so caller-readable FLAC fields never
        // reach event subscribers.
        for (let i = 0; i < body.length; i++) {
           if (preErrors.has(i)) {
              const pre = preErrors.get(i)!;
              if (pre.code === "IMPORT_SKIPPED") {
                 results.skipped++;
                 results.skippedRows.push({ index: i, ...pre });
              } else {
                 results.errors.push({ index: i, ...pre, error: pre.message });
              }
              continue;
           }
           const outcome: any = outcomeByIndex.get(i);
           if (!outcome) continue;
           if (outcome.status === "error") {
              const e = outcome.error;
              if (e.status === 404 || e.code === "FORBIDDEN") {
                 // Collapsed (H10): generic row-authorize/scope failures
                 // answer like the pre-classified conflict above, not as
                 // a distinguishable existence signal. Specific policy
                 // errors about the caller's own payload (tenant
                 // mismatch, FLAC write rejection, workflow lock) keep
                 // their codes — they reveal nothing about other rows.
                 results.errors.push({
                    index: i,
                    code: "IMPORT_CONFLICT",
                    message: "Row could not be imported.",
                    error: "Row could not be imported.",
                 });
                 continue;
              }
              results.errors.push({
                 index: i,
                 code: e.code || "IMPORT_ROW_FAILED",
                 message: e.message || "Import row failed.",
                 ...(e.details?.field ? { field: e.details.field } : {}),
                 error: e.issues || e.errors || e.message,
              });
           } else if (outcome.status === "unchanged") {
              results.unchanged++;
              results.unchangedRows.push(await projectRow(outcome.unit.data, tenancy, "caller"));
              eventRows.unchangedRows.push(await projectRow(outcome.unit.data, tenancy, "system"));
           } else if (outcome.unit.kind === "create") {
              results.created++;
              results.creates.push(await projectRow(outcome.unit.data, tenancy, "caller"));
              eventRows.creates.push(await projectRow(outcome.unit.data, tenancy, "system"));
           } else {
              results.updated++;
              results.updates.push(await projectRow(outcome.unit.data, tenancy, "caller"));
              eventRows.updates.push(await projectRow(outcome.unit.data, tenancy, "system"));
           }
        }

        if (config.hooks?.afterImport && !dryRun) {
           await config.hooks.afterImport(results, c, tx, appContext, { dryRun, mode });
        }
      })(adapter);

      if (!dryRun && (results.created > 0 || results.updated > 0)) {
         await emitEvent(appContext, "import", { ...results, ...eventRows });
         await invalidateCache();
      }

      return c.json({ success: true, results });
}
