import { ApiError } from "../utils/errors.js";
import { getClientIp, getUserAgent } from "../http/request-info.js";
import { computeFieldDiff, sanitizeAuditSnapshot } from "../extensions/audit-helpers.js";
import { syncVirtualTableRecord } from "../search/engine.js";
import { prepareRelationChild, assertPivotTenancy, syncRelations } from "./relations.js";
import { resolveValidators, validateWith } from "../core/validation.js";
import { evaluateWorkflowUpdate, type WorkflowEvaluation } from "../policy/workflow-update.js";
import {
  parseIfMatchToken,
  versionsMatch,
  requireExpectedVersion,
  nextVersionValue,
  preconditionFailedError,
  occFailedError,
} from "../utils/occ.js";

/**
 * Updates a single record. Runs row-level authorization, workflow state and
 * transition enforcement (guards, cascades, field locks), OCC, FLAC write
 * validation, nested relation synchronization through the resolved strategy,
 * outbox, audit, events and OCC ETag on the response.
 */
export async function updateResource(deps: any, c: any) {
  const {
    config, globalConfig, getAdapter, getContext, checkRateLimit, checkAccess,
    resolveTenancyContext, buildRecordPredicate, checkWorkflowParentLock,
    sanitizeWritePayload, runWriteValidation, processUploads,
    getTimestampFields, resolveStrategy, runTransaction,
    shouldRecordOutboxEvent, createOutboxEntry, persistOutboxEntry,
    shouldAuditAction, resolveActorId, dispatchAudit, auditConfigObj,
    auditExcludeFields, auditMaskFields, auditMaskString,
    versionControl, emitEvent, invalidateCache, finalize, resolveWith,
  } = deps;

  const adapter = getAdapter(c);
  const strategy = resolveStrategy(adapter);
  const appContext = await getContext(c);
  await checkRateLimit(c, appContext);
  const id = c.req.param("id")!;

  const tenancy = await resolveTenancyContext(c, appContext, adapter);

  // The scope and soft-delete filters are part of the lookup, so a row
  // outside the caller's scope is reported as not found.
  const recordPredicate = buildRecordPredicate(
    id, appContext, adapter, tenancy.writeTenantCondition || tenancy.tenantCondition
  );
  const ops = adapter.getOperators();

  const existingRecord = await adapter.findFirst(config.table, { where: recordPredicate });
  if (!existingRecord) throw ApiError.notFound();

  await checkAccess(appContext, "update", existingRecord);
  await checkWorkflowParentLock(adapter, existingRecord);

  let body = await c.req.json();

  // Optimistic Concurrency Control (OCC) & Precondition Verification
  if (versionControl) {
    const vField = versionControl.field;
    const currentVersion = existingRecord[vField];

    // 1. Check If-Match HTTP Header
    const ifMatchRaw = c.req.header("If-Match") || c.req.header("if-match");
    let parsedIfMatch: any = undefined;
    if (ifMatchRaw) {
      parsedIfMatch = parseIfMatchToken(ifMatchRaw, currentVersion);
      if (!versionsMatch(currentVersion, parsedIfMatch)) {
        throw preconditionFailedError(currentVersion, parsedIfMatch, existingRecord);
      }
      if (body[vField] === undefined) {
        body[vField] = parsedIfMatch;
      }
    }

    // 2. Check Payload Version (if provided)
    const payloadVersion = body[vField];
    if (payloadVersion !== undefined) {
      if (!versionsMatch(currentVersion, payloadVersion)) {
        throw occFailedError({
          currentVersion,
          expectedVersion: payloadVersion,
          currentRecord: existingRecord,
        });
      }
    }
  }

  // Sanitize write payload (FLAC)
  body = await sanitizeWritePayload(body, appContext, existingRecord);
  await runWriteValidation(body, "update");

  const evaluation: WorkflowEvaluation = await evaluateWorkflowUpdate(
    globalConfig, config, existingRecord, body, appContext, adapter, c, undefined,
  );
  const workflowMatchingTransition = evaluation.matchingTransition ?? null;
  const workflowCurrentState = evaluation.currentState;
  const workflowTargetState = evaluation.targetState;
  const isWorkflowTransitionAttempted = evaluation.isTransitionAttempted;
  const workflowAfterHook = evaluation.afterTransition ?? null;


  // Prevent tenant-hopping
  if (!tenancy.isBypassed && tenancy.isTenancyActive && tenancy.tenantField in body) {
    const attemptedTenant = body[tenancy.tenantField];
    if (attemptedTenant !== undefined) {
      if (Array.isArray(tenancy.tenantVal)) {
        if (!tenancy.tenantVal.includes(attemptedTenant)) {
          throw new ApiError(403, "TENANT_IMMUTABLE", "Cannot change tenant identifier.");
        }
      } else if (attemptedTenant !== tenancy.tenantVal) {
        throw new ApiError(403, "TENANT_IMMUTABLE", "Cannot change tenant identifier.");
      }
    }
    delete body[tenancy.tenantField];
  }

  // 0. Recursive File Upload Processing
  body = await processUploads(body);

  let updatedOutboxEntry: any;
  const record = await runTransaction(c, async (tx: any) => {
    let data = body;
    const stmts: any[] = [];

    if (config.hooks?.beforeUpdate) {
      const hooked = await config.hooks.beforeUpdate(id, data, c, tx, appContext, stmts);
      if (hooked) data = hooked;
    }

    // Resolve Update Validator
    const { update: validator } = resolveValidators(config.validator);
    const validated = await validateWith(validator, data);

    // Strip tenantField from validated if not bypassed
    if (!tenancy.isBypassed && tenancy.isTenancyActive && tenancy.tenantField in validated) {
      delete validated[tenancy.tenantField];
    }

    // Auto Timestamps
    const ts = getTimestampFields();
    if (ts && ts.updated) {
      validated[ts.updated] = new Date().toISOString();
    }

    let expectedVersion: any;
    if (versionControl) {
      const vField = versionControl.field;
      expectedVersion = requireExpectedVersion(data, vField);
      validated[vField] = nextVersionValue(expectedVersion);
    }

    if (strategy === "batch") {
      // 1. Add Parent Statement (if there are fields to update)
      const hasParentFields = Object.keys(validated).length > 0;
      if (hasParentFields) {
        let parentStmt: any = tx.updateStmt(config.table, id, validated);

        if (versionControl) {
          const vField = versionControl.field;
          const updateCondition = ops.and(recordPredicate, ops.eq(adapter.getColumn(config.table as any, vField), expectedVersion));
          parentStmt = parentStmt.where(updateCondition);
        } else {
          parentStmt = parentStmt.where(recordPredicate);
        }

        stmts.push(parentStmt);
      }

      // 2. Sync Relations (if provided)
      if (config.relations) {
        if (config.relations.many) {
          for (const rel of config.relations.many) {
            if (Array.isArray(data[rel.name])) {
              const relStrategy = rel.strategy ?? "replace";
              if (relStrategy === "replace") {
                stmts.push(tx.getDb().delete(rel.table).where(ops.eq(adapter.getColumn(rel.table, rel.foreignKey), id)));
              }

              for (const child of data[rel.name]) {
                const preparedChild = await prepareRelationChild(rel, child, appContext, tenancy, tx);
                stmts.push(tx.insertStmt(rel.table, { ...preparedChild, [rel.foreignKey]: id }));
              }
            }
          }
        }

        if (config.relations.pivots) {
          for (const rel of config.relations.pivots) {
            if (Array.isArray(data[rel.name])) {
              const relStrategy = rel.strategy ?? "replace";
              if (relStrategy === "replace") {
                stmts.push(tx.getDb().delete(rel.table).where(ops.eq(adapter.getColumn(rel.table, rel.foreignKey), id)));
              }

              await assertPivotTenancy(tx, rel, data[rel.name], tenancy);
              for (const item of data[rel.name]) {
                const preparedItem = await prepareRelationChild(rel, item, appContext, tenancy, tx);
                stmts.push(tx.insertStmt(rel.table, { ...preparedItem, [rel.foreignKey]: id }));
              }
            }
          }
        }
      }

      // 3. Workflow Cascade (if defined on transition)
      if (workflowMatchingTransition?.cascade?.length) {
        for (const cas of workflowMatchingTransition.cascade) {
          const rel = config.relations?.many?.find((r: any) => r.name === cas.relation);
          if (!rel) {
            throw new ApiError(500, "CONFIG_ERROR", `Relation '${cas.relation}' not found in resource '${config.name}' relations.many.`);
          }
          const setValues = typeof cas.set === "function"
            ? await cas.set(appContext, existingRecord)
            : cas.set;

          if (setValues && Object.keys(setValues).length > 0) {
            stmts.push(
              tx.getDb().update(rel.table).set(setValues).where(ops.eq(adapter.getColumn(rel.table, rel.foreignKey), id))
            );
          }
        }
      }

      const isTransition = isWorkflowTransitionAttempted && Boolean(workflowMatchingTransition);
      const outboxEvent: any = isTransition ? "transition" : "update";
      if (shouldRecordOutboxEvent(outboxEvent) || (isTransition && shouldRecordOutboxEvent("update"))) {
        const diff = computeFieldDiff(existingRecord, validated, auditExcludeFields, auditMaskFields, auditMaskString);
        const payloadData: Record<string, any> = {
          id,
          data: validated,
          previous: existingRecord,
          diff,
          tenantId: tenancy.isTenancyActive ? tenancy.tenantVal : null,
        };
        if (isTransition) {
          payloadData.workflow = {
            from: workflowCurrentState,
            to: workflowTargetState,
            action: workflowMatchingTransition?.action,
          };
        }
        updatedOutboxEntry = createOutboxEntry(outboxEvent, id, payloadData, tenancy.isTenancyActive ? tenancy.tenantVal : null);
        await persistOutboxEntry(updatedOutboxEntry, tx, c, appContext, stmts);
      }

      let updated: any;
      if (stmts.length > 0) {
        const results = await tx.batch(stmts);
        updated = hasParentFields
          ? (Array.isArray(results[0]) ? results[0][0] : results[0])
          : existingRecord;
      } else {
        updated = existingRecord;
      }

      if (versionControl && !updated) {
        throw occFailedError({
          currentVersion: existingRecord[versionControl.field],
          expectedVersion,
          currentRecord: existingRecord,
        });
      }

      if (config.search?.virtualTable?.sync === "hooks") {
        await syncVirtualTableRecord("update", updated, config.search.virtualTable, (config.search.fields || []) as string[], tx);
      }

      if (config.hooks?.afterUpdate) {
        await config.hooks.afterUpdate(updated, c, tx, appContext);
      }

      return updated;
    } else {
      // Traditional imperative strategy
      // 1. Update Parent
      let updated: any;
      if (Object.keys(validated).length > 0) {
        let updateQuery: any = tx.updateStmt(config.table, id, validated);

        if (versionControl) {
          const vField = versionControl.field;
          const updateCondition = ops.and(recordPredicate, ops.eq(adapter.getColumn(config.table as any, vField), expectedVersion));
          updateQuery = updateQuery.where(updateCondition);
        } else {
          updateQuery = updateQuery.where(recordPredicate);
        }

        const results = await updateQuery;
        updated = Array.isArray(results) ? results[0] : results;

        if (versionControl && !updated) {
          throw occFailedError({
            currentVersion: existingRecord[versionControl.field],
            expectedVersion,
            currentRecord: existingRecord,
          });
        } else if (!updated) {
          throw ApiError.notFound();
        }
      } else {
        updated = existingRecord;
      }

      // 2. Sync Relations (if provided)
      if (config.relations) {
        if (config.relations.many) {
          for (const rel of config.relations.many) {
            if (Array.isArray(data[rel.name])) {
              const relStmts = await syncRelations(tx, rel, id, data[rel.name], false, tenancy, appContext);
              for (const stmt of relStmts) await stmt;
            }
          }
        }

        if (config.relations.pivots) {
          for (const rel of config.relations.pivots) {
            if (Array.isArray(data[rel.name])) {
              const relStmts = await syncRelations(tx, rel, id, data[rel.name], true, tenancy, appContext);
              for (const stmt of relStmts) await stmt;
            }
          }
        }
      }

      // 3. Workflow Cascade (if defined on transition)
      if (workflowMatchingTransition?.cascade?.length) {
        for (const cas of workflowMatchingTransition.cascade) {
          const rel = config.relations?.many?.find((r: any) => r.name === cas.relation);
          if (!rel) {
            throw new ApiError(500, "CONFIG_ERROR", `Relation '${cas.relation}' not found in resource '${config.name}' relations.many.`);
          }
          const setValues = typeof cas.set === "function"
            ? await cas.set(appContext, existingRecord)
            : cas.set;

          if (setValues && Object.keys(setValues).length > 0) {
            await tx.getDb().update(rel.table).set(setValues).where(ops.eq(adapter.getColumn(rel.table, rel.foreignKey), id));
          }
        }
      }

      const isTransitionImperative = isWorkflowTransitionAttempted && Boolean(workflowMatchingTransition);
      const outboxEventImperative: any = isTransitionImperative ? "transition" : "update";
      if (shouldRecordOutboxEvent(outboxEventImperative) || (isTransitionImperative && shouldRecordOutboxEvent("update"))) {
        const diff = computeFieldDiff(existingRecord, updated, auditExcludeFields, auditMaskFields, auditMaskString);
        const payloadData: Record<string, any> = {
          id,
          data: updated,
          previous: existingRecord,
          diff,
          tenantId: tenancy.isTenancyActive ? tenancy.tenantVal : null,
        };
        if (isTransitionImperative) {
          payloadData.workflow = {
            from: workflowCurrentState,
            to: workflowTargetState,
            action: workflowMatchingTransition?.action,
          };
        }
        updatedOutboxEntry = createOutboxEntry(outboxEventImperative, id, payloadData, tenancy.isTenancyActive ? tenancy.tenantVal : null);
        await persistOutboxEntry(updatedOutboxEntry, tx, c, appContext);
      }

      if (config.search?.virtualTable?.sync === "hooks") {
        await syncVirtualTableRecord("update", updated, config.search.virtualTable, (config.search.fields || []) as string[], tx);
      }

      if (config.hooks?.afterUpdate) {
        await config.hooks.afterUpdate(updated, c, tx, appContext);
      }

      return updated;
    }
  });

  if (workflowAfterHook) {
    await workflowAfterHook();
  }

  await emitEvent(appContext, "update", record, undefined, tenancy, c);
  await invalidateCache();

  // Reload if necessary
  let finalRecord = record;
  const reloadWith = resolveWith("detail");
  if (reloadWith) {
    const reloaded = await adapter.findFirst(config.table, {
      where: (cols: any, { eq }: any) => eq(cols.id, id),
      with: reloadWith,
      queryKey: config.queryKey ?? config.name
    });
    if (reloaded) finalRecord = reloaded;
  }

  const isTransition = isWorkflowTransitionAttempted && Boolean(workflowMatchingTransition);
  const auditAction: any = isTransition ? "transition" : "update";

  if (shouldAuditAction(auditAction) || (isTransition && shouldAuditAction("update"))) {
    const actorId = await resolveActorId(c, appContext);
    const diff = computeFieldDiff(existingRecord, record, auditExcludeFields, auditMaskFields, auditMaskString);
    let customMeta: Record<string, unknown> | undefined;
    if (auditConfigObj?.metadata) {
      customMeta = await auditConfigObj.metadata(c, appContext, record as any);
    }
    if (isTransition) {
      customMeta = {
        ...customMeta,
        workflow: {
          from: workflowCurrentState,
          to: workflowTargetState,
          action: workflowMatchingTransition?.action,
        },
      };
    }
    await dispatchAudit({
      resource: config.name,
      recordId: id,
      action: auditAction,
      actorId,
      tenantId: tenancy.isTenancyActive ? String(tenancy.tenantVal) : null,
      diff,
      oldData: auditConfigObj?.includeSnapshots
        ? sanitizeAuditSnapshot(existingRecord, auditExcludeFields, auditMaskFields, auditMaskString)
        : null,
      newData: auditConfigObj?.includeSnapshots
        ? sanitizeAuditSnapshot(record, auditExcludeFields, auditMaskFields, auditMaskString)
        : null,
      metadata: customMeta,
      ip: getClientIp(c),
      userAgent: getUserAgent(c),
      timestamp: new Date().toISOString(),
    }, c, appContext);
  }

  if (versionControl) {
    const vField = versionControl.field;
    const updatedVersion = (finalRecord as any)?.[vField];
    if (updatedVersion !== undefined && updatedVersion !== null) {
      c.header("ETag", `W/"${updatedVersion}"`);
    }
  }

  return c.json({
    success: true,
    data: await finalize(finalRecord, appContext, config, c, "detail", tenancy)
  });
}
