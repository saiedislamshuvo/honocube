/**
 * The import executor — foreign-key resolution, validation, and row writes.
 * Moved from the kernel factory (RFC 0003 Phase 3.7). Everything the kernel
 * owns (adapters, transactions, tenancy, audit/search hooks) arrives through
 * the ImportRequest context — the engine holds no global state.
 */

export interface ImportRequest {
  c: any;
  isPreview: boolean;
  config: any;
  getAdapter: (c: any) => any;
  getContext: (c: any) => Promise<any> | any;
  checkRateLimit: (c: any, appContext: any) => Promise<void> | void;
  checkAccess: (appContext: any, action: string) => Promise<void> | void;
  resolveTenancy: (c: any, appContext: any, adapter: any) => Promise<any> | any;
  runTransaction: (c: any, fn: (tx: any) => Promise<any>) => Promise<any>;
  sanitizeWritePayload: (data: any, appContext: any, existing?: any) => Promise<any> | any;
  resolveValidators: (validator: any) => { create: any; update: any };
  buildConstraintConditions: (appContext: any, adapter: any, tenantCondition?: any) => any[];
  syncSearch?: (action: string, record: any, tx: any) => Promise<void> | void;
  // Resource-closure helpers the kernel owns (RFC 0003 Phase 3.7 ctx).
  emitEvent?: (...args: any[]) => any;
  generateSeriesNumber: (...args: any[]) => Promise<any> | any;
  getTimestampFields: () => any;
  invalidateCache?: (...args: any[]) => any;
  occFailedError: (...args: any[]) => any;
  resolveStrategy: (...args: any[]) => any;
  syncRelations?: (...args: any[]) => Promise<any> | any;
  validateWith: (...args: any[]) => any;
  versionControl: any;
  /** ApiError constructor from the kernel — same envelope semantics. */
  ApiError: any;
}

    export async function handleImport(req: ImportRequest): Promise<any> {
  const {
    c,
    isPreview,
    config,
    getAdapter,
    getContext,
    checkRateLimit,
    checkAccess,
    resolveTenancy,
    runTransaction,
    sanitizeWritePayload,
    resolveValidators,
    buildConstraintConditions,
    syncSearch,
    emitEvent,
    generateSeriesNumber,
    getTimestampFields,
    invalidateCache,
    occFailedError,
    resolveStrategy,
    syncRelations,
    validateWith,
    versionControl,
    ApiError,
  } = req as any;
      const adapter = getAdapter(c);
      const appContext = (await getContext(c)) as any;
      await checkRateLimit(c, appContext);
      await checkAccess(appContext, isPreview ? "import-preview" : "import-execute");

      const tenancy = await resolveTenancy(c, appContext, adapter);

      let body = await c.req.json();
      if (!Array.isArray(body)) throw new ApiError(400, "INVALID_PAYLOAD", "Import payload must be an array of objects.");

      // The payload is not truncated: a partial import that looks like a
      // complete one is worse than a refused request. The caller is told
      // how many rows it sent and the limit it has to chunk them by.
      const maxRows = config.import?.maxRowsPerRequest ?? 100;
      if (body.length > maxRows) {
        throw new ApiError(
          400,
          "INVALID_PAYLOAD",
          `Import payload has ${body.length} rows, but the limit for '${config.name}' is ${maxRows}. Send the rows in chunks of ${maxRows} or fewer.`,
          { rows: body.length, limit: maxRows }
        );
      }

      const results = {
        creates: [] as any[],
        updates: [] as any[],
        unchanged: [] as any[],
        errors: [] as any[]
      };

      await runTransaction(c, async (tx: any) => {
        // 1. Hook
        if (config.hooks?.beforeImport) {
          const hooked = await config.hooks.beforeImport(body, c, tx, appContext, { isPreview });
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
        }
        const fkRules: FKRule[] = [];
        if (config.import?.foreignKeys) {
          for (const [srcKey, def] of Object.entries((config.import.foreignKeys as Record<string, any>) || {})) {
            if (def.table) {
              const targetCols = adapter.getColumns(def.table as any) as Record<string, any>;
              const lookupField = def.lookupField || (targetCols.name ? "name" : (targetCols.title ? "title" : (targetCols.slug ? "slug" : "id")));
              fkRules.push({
                sourceField: srcKey,
                targetField: def.targetField || srcKey,
                table: def.table,
                lookupField,
                referenceKey: def.referenceKey || "id",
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
            if (lCol) {
              const targetRecords = await adapter.findMany(rule.table, {
                where: (tCols: any, ops: any) => {
                  const terms = valArray.flatMap((v) => [
                    ops.eq(tCols[rule.lookupField], v),
                    ops.eq(tCols[rule.referenceKey], v),
                  ]);
                  return terms.length === 1 ? terms[0] : ops.or(...terms);
                },
              });

              const lookupMap = new Map<any, any>();
              for (const tr of targetRecords) {
                for (const key of [tr[rule.lookupField], tr[rule.referenceKey]]) {
                  lookupMap.set(key, tr[rule.referenceKey]);
                  lookupMap.set(String(key), tr[rule.referenceKey]);
                }
              }

              for (let i = 0; i < body.length; i++) {
                const row = body[i];
                const srcVal = row[rule.sourceField];
                const tgtVal = row[rule.targetField];

                const valToLookup = (srcVal !== undefined && srcVal !== null && srcVal !== "")
                  ? srcVal
                  : (rule.sourceField !== rule.targetField && tgtVal !== undefined && tgtVal !== null && (typeof tgtVal === "number" || (typeof tgtVal === "string" && tgtVal.trim() !== "")))
                    ? tgtVal
                    : undefined;

                if (valToLookup !== undefined) {
                  const resolved = lookupMap.get(valToLookup) ?? lookupMap.get(String(valToLookup));
                  if (resolved !== undefined) {
                    row[rule.targetField] = resolved;
                    if (rule.sourceField !== rule.targetField) {
                      delete row[rule.sourceField];
                    }
                  } else {
                    rowFkErrors.set(i, `Foreign key resolution failed: '${rule.sourceField}' with value '${valToLookup}' was not found.`);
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
           const lookupConfig = config.import!.lookupBy;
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
              const lookupConfig = config.import!.lookupBy;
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
           const lookupConfig = config.import!.lookupBy;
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

        const { create: createValidator, update: updateValidator } = resolveValidators(config.validator);

        const ts = getTimestampFields();
        const stmts: any[] = [];
        const strategy = resolveStrategy(tx);
        const importSeriesTracker = new Map<string, number>();

        for (let i = 0; i < body.length; i++) {
           if (rowFkErrors.has(i)) {
              results.errors.push({ index: i, error: rowFkErrors.get(i)! });
              continue;
           }
           const rawRow = body[i];
           const existing = findExisting(rawRow);

           // The row matched a record the caller may not write — it belongs
           // to somebody else, or it has been soft-deleted. Updating it would
           // cross the row-level scope, so it is refused instead.
           if (!existing) {
              const forbidden = findForbidden(rawRow);
              if (forbidden) {
                 const reason = config.softDelete && forbidden[config.softDelete] != null
                    ? `Row matches a soft-deleted record.`
                    : `Row matches a record that is outside the caller's scope.`;
                 results.errors.push({ index: i, error: reason });
                 continue;
              }
           }

           const isUpdate = !!existing;

           if (!isUpdate && config.namingSeries) {
              const sField = config.namingSeries.field;
              const allowManual = config.namingSeries.allowManual ?? false;
              if (!allowManual || rawRow[sField] === undefined || rawRow[sField] === null || rawRow[sField] === "") {
                 rawRow[sField] = await generateSeriesNumber(rawRow, appContext, tenancy, tx, importSeriesTracker);
              }
           }

           let validatedRow: any;
           try {
              validatedRow = isUpdate
                 ? await validateWith(updateValidator, rawRow)
                 : await validateWith(createValidator, rawRow);
              await sanitizeWritePayload(validatedRow, appContext, existing);
           } catch (e: any) {
              results.errors.push({ index: i, error: e.issues || e.errors || e.message });
              continue;
           }
           
           if (!isUpdate) {
              // Create
              if (!tenancy.isBypassed && tenancy.isTenancyActive) {
                 if (Array.isArray(tenancy.tenantVal)) {
                    if (validatedRow[tenancy.tenantField] !== undefined) {
                       if (!tenancy.tenantVal.includes(validatedRow[tenancy.tenantField])) {
                          results.errors.push({ index: i, error: `Invalid tenant identifier: ${validatedRow[tenancy.tenantField]}` });
                          continue;
                       }
                    } else if (tenancy.tenantVal.length === 1) {
                       validatedRow[tenancy.tenantField] = tenancy.tenantVal[0];
                    } else {
                       results.errors.push({ index: i, error: `Tenant identifier is ambiguous for row ${i}.` });
                       continue;
                    }
                 } else if (tenancy.tenantVal !== undefined && tenancy.tenantVal !== null) {
                    validatedRow[tenancy.tenantField] = tenancy.tenantVal;
                 }
              }

              if (ts?.created && !validatedRow[ts.created]) validatedRow[ts.created] = new Date().toISOString();
              if (ts?.updated) validatedRow[ts.updated] = new Date().toISOString();
              
              results.creates.push(validatedRow);
              if (!isPreview) {
                 const rowHasRelations = !!config.relations && [
                    ...(config.relations.many || []),
                    ...(config.relations.pivots || [])
                 ].some(r => Array.isArray(rawRow[r.name]));

                 // The foreign key of a child row points at the parent, and the
                 // parent's id is only known once the parent has been inserted.
                 // An id supplied by the client is used as-is; otherwise the
                 // adapter builds a dialect-appropriate expression that
                 // resolves to it when the child is inserted.
                 const batchParentId = rowHasRelations
                    ? (validatedRow.id != null ? validatedRow.id : tx.parentIdExpression?.(config.table))
                    : undefined;

                 if (strategy === "batch" && (!rowHasRelations || batchParentId !== undefined)) {
                    stmts.push(tx.insertStmt(config.table, validatedRow));

                    if (config.relations) {
                      const parentId = batchParentId;
                      if (config.relations.many) {
                        for (const rel of config.relations.many) {
                          if (Array.isArray(rawRow[rel.name])) {
                            for (const child of rawRow[rel.name]) {
                              stmts.push(tx.insertStmt(rel.table, { ...child, [rel.foreignKey]: parentId }));
                            }
                          }
                        }
                      }
                      if (config.relations.pivots) {
                        for (const rel of config.relations.pivots) {
                          if (Array.isArray(rawRow[rel.name])) {
                            for (const item of rawRow[rel.name]) {
                              stmts.push(tx.insertStmt(rel.table, { ...item, [rel.foreignKey]: parentId }));
                            }
                          }
                        }
                      }
                    }
                 } else {
                    const inserted: any = await tx.insert(config.table, validatedRow);
                    if (config.search?.virtualTable?.sync === "hooks") {
                      await syncSearch?.("create", inserted, tx);
                    }
                    if (config.relations) {
                       if (config.relations.many) {
                         for (const rel of config.relations.many) {
                           if (Array.isArray(rawRow[rel.name])) {
                             for (const child of rawRow[rel.name]) {
                               await tx.insert(rel.table, { ...child, [rel.foreignKey]: inserted.id });
                             }
                           }
                         }
                       }
                       if (config.relations.pivots) {
                         for (const rel of config.relations.pivots) {
                           if (Array.isArray(rawRow[rel.name])) {
                             for (const item of rawRow[rel.name]) {
                               await tx.insert(rel.table, { ...item, [rel.foreignKey]: inserted.id });
                             }
                           }
                         }
                       }
                    }
                 }
              }
           } else {
              // Update
              if (!tenancy.isBypassed && tenancy.isTenancyActive && tenancy.tenantField in validatedRow) {
                 const attemptedTenant = validatedRow[tenancy.tenantField];
                 if (attemptedTenant !== undefined) {
                    if (Array.isArray(tenancy.tenantVal)) {
                       if (!tenancy.tenantVal.includes(attemptedTenant)) {
                          results.errors.push({ index: i, error: `Cannot change tenant identifier on row ${i}.` });
                          continue;
                       }
                    } else if (attemptedTenant !== tenancy.tenantVal) {
                       results.errors.push({ index: i, error: `Cannot change tenant identifier on row ${i}.` });
                       continue;
                    }
                 }
                 delete validatedRow[tenancy.tenantField];
              }

              const isUnchanged = Object.keys(validatedRow).every(k => existing[k] === validatedRow[k]);
              if (isUnchanged) {
                 const hasRelations = config.relations && [
                    ...(config.relations.many || []),
                    ...(config.relations.pivots || [])
                 ].some(r => rawRow[r.name] !== undefined);
                 
                 if (!hasRelations) {
                    results.unchanged.push(validatedRow);
                    continue;
                 }
              }

              let expectedVersion: any;
              if (versionControl) {
                 const vField = versionControl.field;
                 expectedVersion = rawRow[vField];
                 if (expectedVersion === undefined) {
                    results.errors.push({ index: i, error: `Version control field '${vField}' is required for update.` });
                    continue;
                 }
                 validatedRow[vField] = expectedVersion + 1;
              }
              
              if (ts?.updated) validatedRow[ts.updated] = new Date().toISOString();
              
              results.updates.push(validatedRow);
              if (!isPreview) {
                 const idCol = (cols as any).id;

                 // The row's id, the version it is expected to be at, and the
                 // soft-delete filter and the row-level scope — so that a row
                 // that stops matching between the lookup and the write is
                 // not written.
                 const updateConditions: any[] = [ops.eq(idCol, existing.id as any)];
                 if (versionControl) {
                    const vField = versionControl.field;
                    updateConditions.push(ops.eq(tx.getColumn(config.table as any, vField), expectedVersion));
                 }
                 if (constraintConditions.length > 0) {
                    updateConditions.push(ops.and(...constraintConditions));
                 }

                 // The statement builder already filters on the row's id; the
                 // version and the constraints are added on top.
                 const buildUpdateStatement = () => {
                    const statement = tx.updateStmt(config.table, existing.id, validatedRow);
                    return updateConditions.length > 1 ? statement.where(ops.and(...updateConditions)) : statement;
                 };

                 if (strategy === "batch") {
                    const updateStmt: any = buildUpdateStatement();
                    stmts.push(updateStmt);
                    
                    if (config.relations) {
                       if (config.relations.many) {
                          for (const rel of config.relations.many) {
                             if (Array.isArray(rawRow[rel.name])) {
                                const relStmts = await syncRelations(tx, rel, existing.id, rawRow[rel.name], false);
                                stmts.push(...relStmts);
                             }
                          }
                       }
                       if (config.relations.pivots) {
                          for (const rel of config.relations.pivots) {
                             if (Array.isArray(rawRow[rel.name])) {
                                const relStmts = await syncRelations(tx, rel, existing.id, rawRow[rel.name], true);
                                stmts.push(...relStmts);
                             }
                          }
                       }
                    }
                 } else {
                    const updateQuery: any = buildUpdateStatement();
                    const res = await updateQuery;
                    const updatedRec = Array.isArray(res) ? res[0] : (res ?? { ...existing, ...validatedRow });
                    if (versionControl && !updatedRec) throw occFailedError(undefined, `OCC failed at row ${i}.`);
                    if (config.search?.virtualTable?.sync === "hooks") {
                      await syncSearch?.("update", updatedRec, tx);
                    }
                    
                    if (config.relations) {
                       if (config.relations.many) {
                          for (const rel of config.relations.many) {
                             if (Array.isArray(rawRow[rel.name])) {
                                const relStmts = await syncRelations(tx, rel, existing.id, rawRow[rel.name], false);
                                for (const stmt of relStmts) await stmt;
                             }
                          }
                       }
                       if (config.relations.pivots) {
                          for (const rel of config.relations.pivots) {
                             if (Array.isArray(rawRow[rel.name])) {
                                const relStmts = await syncRelations(tx, rel, existing.id, rawRow[rel.name], true);
                                for (const stmt of relStmts) await stmt;
                             }
                          }
                       }
                    }
                 }
              }
           }
        }

        if (!isPreview && stmts.length > 0 && strategy === "batch") {
           await tx.batch(stmts);
        }

        if (config.hooks?.afterImport) {
           await config.hooks.afterImport(results, c, tx, appContext, { isPreview });
        }
      });

      if (!isPreview && (results.creates.length > 0 || results.updates.length > 0)) {
         await emitEvent(appContext, "import", results);
         await invalidateCache();
      }

      return c.json({ success: true, results });
}
