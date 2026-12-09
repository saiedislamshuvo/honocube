import { ApiError } from "../utils/errors.js";
import { getClientIp, getUserAgent } from "../http/request-info.js";
import { computeFieldDiff, sanitizeAuditSnapshot } from "../extensions/audit-helpers.js";
import { syncVirtualTableRecord } from "../search/engine.js";
import { prepareRelationChild, assertPivotTenancy } from "./relations.js";
import { resolveValidators, validateWith } from "../core/validation.js";

/**
 * Creates a record. Runs FLAC write validation, workflow initial state,
 * naming-series generation, tenant stamping, schema validation, timestamps,
 * and nested relation writes through the resolved strategy (batch when the
 * parent id can be known, transactional imperative otherwise). Outbox, audit
 * and event seams run exactly as before.
 */
export async function createResource(deps: any, c: any) {
  const {
    config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, processUploads, sanitizeWritePayload,
    runWriteValidation, generateSeriesNumber, getTimestampFields,
    shouldRecordOutboxEvent, createOutboxEntry, persistOutboxEntry, getOutboxFeatures,
    shouldAuditAction, resolveActorId, dispatchAudit, auditConfigObj,
    auditExcludeFields, auditMaskFields, auditMaskString,
    resolveStrategy, runTransaction, emitEvent, invalidateCache, finalize, resolveWith,
  } = deps;

  const adapter = getAdapter(c);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  await checkAccess(appContext, "create");

  const tenancy = await resolveTenancyContext(c, appContext, adapter);
  let body = await c.req.json();

  // 0. Recursive File Upload Processing
  body = await processUploads(body);

  let createdOutboxEntry: any;
  // Nested children need the generated parent id; the imperative path
  // reads the real id after insert, so it must run inside a transaction.
  const createHasRelations = !!(config.relations?.many?.length || config.relations?.pivots?.length);
  const createHasOutbox = shouldRecordOutboxEvent("create") && Boolean(globalConfig?.outbox?.sink || getOutboxFeatures().length > 0);
  const record = await runTransaction(c, async (tx: any) => {
    let data = body;
    const stmts: any[] = [];

    // Sanitize write payload (FLAC)
    data = await sanitizeWritePayload(data, appContext);
    await runWriteValidation(data, "create");

    // Document Workflow: Stamp initial state
    if (config.workflow) {
      const statusField = config.workflow.field ?? "status";
      const initialStatus = config.workflow.initial ?? "draft";
      data[statusField] = initialStatus;
    }

    // Naming Series Generation
    if (config.namingSeries) {
      const sField = config.namingSeries.field;
      const allowManual = config.namingSeries.allowManual ?? false;
      if (!allowManual || data[sField] === undefined || data[sField] === null || data[sField] === "") {
        data[sField] = await generateSeriesNumber(data, appContext, tenancy, tx);
      }
    }

    if (config.hooks?.beforeCreate) {
      const hooked = await config.hooks.beforeCreate(data, c, tx, appContext, stmts);
      if (hooked) data = hooked;
    }

    // Automatic tenant stamping / validation on data
    if (!tenancy.isBypassed && tenancy.isTenancyActive) {
      if (Array.isArray(tenancy.tenantVal)) {
        if (data[tenancy.tenantField] !== undefined) {
          if (!tenancy.tenantVal.includes(data[tenancy.tenantField])) {
            throw new ApiError(403, "TENANT_ACCESS_DENIED", "You do not have access to the specified tenant.");
          }
        } else if (tenancy.tenantVal.length === 1) {
          data[tenancy.tenantField] = tenancy.tenantVal[0];
        } else {
          throw new ApiError(400, "TENANT_REQUIRED", "Tenant identifier is ambiguous; please specify tenant in payload.");
        }
      } else if (tenancy.tenantVal !== undefined && tenancy.tenantVal !== null) {
        data[tenancy.tenantField] = tenancy.tenantVal;
      }
    }

    // Resolve Create Validator
    const { create: validator } = resolveValidators(config.validator);
    const validated = await validateWith(validator, data);

    // Ensure validated has tenant stamped as well
    if (!tenancy.isBypassed && tenancy.isTenancyActive) {
      if (Array.isArray(tenancy.tenantVal)) {
        if (validated[tenancy.tenantField] !== undefined) {
          if (!tenancy.tenantVal.includes(validated[tenancy.tenantField])) {
            throw new ApiError(403, "TENANT_ACCESS_DENIED", "You do not have access to the specified tenant.");
          }
        } else if (tenancy.tenantVal.length === 1) {
          validated[tenancy.tenantField] = tenancy.tenantVal[0];
        }
      } else if (tenancy.tenantVal !== undefined && tenancy.tenantVal !== null) {
        validated[tenancy.tenantField] = tenancy.tenantVal;
      }
    }

    // Auto Timestamps
    const ts = getTimestampFields();
    if (ts) {
      const now = new Date().toISOString();
      if (ts.created && !(ts.created in validated)) validated[ts.created] = now;
      if (ts.updated) validated[ts.updated] = now;
    }

    // The foreign key of a child row points at the parent, and the parent's
    // id is only known once the parent has been inserted.
    const hasRelations = !!(config.relations?.many?.length || config.relations?.pivots?.length);
    const hasOutbox = shouldRecordOutboxEvent("create") && Boolean(globalConfig?.outbox?.sink || getOutboxFeatures().length > 0);
    const needsParentId = hasRelations || hasOutbox;
    const explicitParentId = validated.id;
    const batchParentId = !needsParentId
      ? undefined
      : explicitParentId != null
        ? explicitParentId
        : tx.parentIdExpression?.(config.table);
    // Resolve batch support from the executing adapter: inside a forced
    // transaction the tx adapter may not expose batch(), so fall back to
    // the imperative path which works on any driver.
    const useBatch = resolveStrategy(tx) === "batch" && (!needsParentId || batchParentId !== undefined);

    if (useBatch) {
      // 1. Add Parent Statement
      stmts.push(tx.insertStmt(config.table, validated));

      // 2. Add Many/Pivot Relations
      if (config.relations) {
        if (config.relations.many) {
          for (const rel of config.relations.many) {
            const children = data[rel.name];
            if (Array.isArray(children)) {
              for (const child of children) {
                const preparedChild = await prepareRelationChild(rel, child, appContext, tenancy, tx);
                stmts.push(tx.insertStmt(rel.table, {
                  ...preparedChild,
                  [rel.foreignKey]: batchParentId
                }));
              }
            }
          }
        }

        if (config.relations.pivots) {
          for (const rel of config.relations.pivots) {
            const items = data[rel.name];
            if (Array.isArray(items)) {
              await assertPivotTenancy(tx, rel, items, tenancy);
              for (const item of items) {
                const preparedItem = await prepareRelationChild(rel, item, appContext, tenancy, tx);
                stmts.push(tx.insertStmt(rel.table, {
                  ...preparedItem,
                  [rel.foreignKey]: batchParentId
                }));
              }
            }
          }
        }
      }

      if (shouldRecordOutboxEvent("create")) {
        createdOutboxEntry = createOutboxEntry(
          "create",
          explicitParentId ?? batchParentId ?? "0",
          { id: explicitParentId != null ? explicitParentId : null, data: validated, tenantId: tenancy.isTenancyActive ? tenancy.tenantVal : null },
          tenancy.isTenancyActive ? tenancy.tenantVal : null
        );
        await persistOutboxEntry(createdOutboxEntry, tx, c, appContext, stmts);
      }

      const results = await tx.batch(stmts);
      const inserted = Array.isArray(results[0]) ? results[0][0] : results[0];

      if (createdOutboxEntry) {
        const finalId = inserted?.id ?? createdOutboxEntry.recordId;
        createdOutboxEntry.recordId = finalId;
        createdOutboxEntry.payload.id = finalId;
        createdOutboxEntry.payload.data = inserted;
      }

      if (config.search?.virtualTable?.sync === "hooks") {
        await syncVirtualTableRecord("create", inserted, config.search.virtualTable, (config.search.fields || []) as string[], tx);
      }

      if (config.hooks?.afterCreate) {
        await config.hooks.afterCreate(inserted, c, tx, appContext);
      }

      return inserted;
    } else {
      // Traditional imperative strategy
      // 1. Save Parent
      const inserted: any = await tx.insert(config.table, validated);
      const parentId = inserted.id;

      // 2. Save Many/Pivot Relations
      if (config.relations) {
        if (config.relations.many) {
          for (const rel of config.relations.many) {
            const children = data[rel.name];
            if (Array.isArray(children)) {
              for (const child of children) {
                const preparedChild = await prepareRelationChild(rel, child, appContext, tenancy, tx);
                await tx.insert(rel.table, { ...preparedChild, [rel.foreignKey]: parentId });
              }
            }
          }
        }

        if (config.relations.pivots) {
          for (const rel of config.relations.pivots) {
            const items = data[rel.name];
            if (Array.isArray(items)) {
              await assertPivotTenancy(tx, rel, items, tenancy);
              for (const item of items) {
                const preparedItem = await prepareRelationChild(rel, item, appContext, tenancy, tx);
                await tx.insert(rel.table, { ...preparedItem, [rel.foreignKey]: parentId });
              }
            }
          }
        }
      }

      if (shouldRecordOutboxEvent("create")) {
        createdOutboxEntry = createOutboxEntry(
          "create",
          parentId,
          { id: parentId, data: inserted, tenantId: tenancy.isTenancyActive ? tenancy.tenantVal : null },
          tenancy.isTenancyActive ? tenancy.tenantVal : null
        );
        await persistOutboxEntry(createdOutboxEntry, tx, c, appContext);
      }

      if (config.search?.virtualTable?.sync === "hooks") {
        await syncVirtualTableRecord("create", inserted, config.search.virtualTable, (config.search.fields || []) as string[], tx);
      }

      if (config.hooks?.afterCreate) {
        await config.hooks.afterCreate(inserted, c, tx, appContext);
      }

      return inserted;
    }
  }, createHasRelations || createHasOutbox);

  await emitEvent(appContext, "create", record, undefined, tenancy, c);
  await invalidateCache();

  // Reload with relations if necessary (since we just saved them)
  let finalRecord = record;
  const idCol = (adapter.getColumns(config.table as any) as any).id;
  const recordId = record[idCol.name] || record.id;

  const reloadWith = resolveWith("detail");
  if (reloadWith && recordId) {
    const reloaded = await adapter.findFirst(config.table, {
      where: (cols: any, { eq }: any) => eq(cols.id, recordId),
      with: reloadWith,
      queryKey: config.queryKey ?? config.name
    });
    if (reloaded) finalRecord = reloaded;
  }

  if (shouldAuditAction("create")) {
    const actorId = await resolveActorId(c, appContext);
    const diff = computeFieldDiff(null, record, auditExcludeFields, auditMaskFields, auditMaskString);
    let customMeta: Record<string, unknown> | undefined;
    if (auditConfigObj?.metadata) {
      customMeta = await auditConfigObj.metadata(c, appContext, record as any);
    }
    await dispatchAudit({
      resource: config.name,
      recordId: record.id,
      action: "create",
      actorId,
      tenantId: tenancy.isTenancyActive ? String(tenancy.tenantVal) : null,
      diff,
      oldData: null,
      newData: auditConfigObj?.includeSnapshots
        ? sanitizeAuditSnapshot(record, auditExcludeFields, auditMaskFields, auditMaskString)
        : null,
      metadata: customMeta,
      ip: getClientIp(c),
      userAgent: getUserAgent(c),
      timestamp: new Date().toISOString(),
    }, c, appContext);
  }

  return c.json({
    success: true,
    data: await finalize(finalRecord, appContext, config, c, "detail", tenancy)
  }, 201);
}
