import { ApiError } from "../utils/errors.js";
import { getClientIp, getUserAgent } from "../http/request-info.js";
import { computeFieldDiff, sanitizeAuditSnapshot } from "../extensions/audit-helpers.js";
import { syncVirtualTableRecord } from "../search/engine.js";
import { prepareRelationChild, assertPivotTenancy, syncRelations } from "./relations.js";
import { resolveValidators, validateWith } from "../core/validation.js";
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

  let workflowAfterHook: (() => Promise<void>) | null = null;
  let workflowMatchingTransition: any = null;
  let workflowCurrentState: string | undefined;
  let workflowTargetState: string | undefined;
  let isWorkflowTransitionAttempted = false;

  // Document Workflow: Enforce state transitions & per-state field locks
  if (config.workflow) {
    const statusField = config.workflow.field ?? "status";
    const initialStatus = config.workflow.initial ?? "draft";
    const currentState = existingRecord[statusField] ?? initialStatus;
    const targetState = body[statusField];
    const isTransitionAttempted = targetState !== undefined && targetState !== currentState;

    workflowCurrentState = currentState;
    workflowTargetState = targetState;
    isWorkflowTransitionAttempted = isTransitionAttempted;

    const stateConfig = config.workflow.states?.[currentState];
    const defaultEditableStates = config.workflow.editableStates ?? [initialStatus];
    const isStateFullyEditable = stateConfig ? (stateConfig.editable === true) : defaultEditableStates.includes(currentState);

    if (stateConfig?.roles) {
      // State-level roles are resolved through the policy enforcer in deps' checkAccess;
      // here we preserve the inline guard from the original handler.
      const getUserRoles = deps.getUserRoles;
      const userRoles = await getUserRoles(appContext);
      const hasRole = userRoles.some((r: string) => stateConfig.roles!.includes(r));
      if (!hasRole) {
        throw new ApiError(403, "WORKFLOW_FORBIDDEN", `Not authorized to modify documents in state '${currentState}'.`);
      }
    }

    if (!isTransitionAttempted) {
      if (!isStateFullyEditable) {
        const allowedFields = stateConfig?.allowFields ?? [];
        const fieldsAttempted = Object.keys(body).filter(k => k !== statusField);
        if (allowedFields.length === 0) {
          throw new ApiError(403, "WORKFLOW_LOCKED", `Document in state '${currentState}' is locked and cannot be modified.`);
        }
        for (const f of fieldsAttempted) {
          if (!allowedFields.includes(f)) {
            if (config.fieldViolationStrategy === "reject") {
              throw new ApiError(403, "FIELD_FORBIDDEN", `Field '${f}' cannot be modified while document is in state '${currentState}'.`);
            } else {
              delete body[f];
            }
          }
        }
      }
    } else {
      const matchingTransition = config.workflow.transitions.find((t: any) => {
        if (t.to !== targetState) return false;
        if (t.from === "*") return true;
        if (Array.isArray(t.from)) return t.from.includes(currentState);
        return t.from === currentState;
      });

      if (!matchingTransition) {
        throw new ApiError(400, "INVALID_TRANSITION", `Cannot transition document from '${currentState}' to '${targetState}'.`);
      }

      workflowMatchingTransition = matchingTransition;

      if (matchingTransition.roles) {
        const userRoles = await deps.getUserRoles(appContext);
        const hasRole = userRoles.some((r: string) => matchingTransition.roles!.includes(r));
        if (!hasRole) {
          throw new ApiError(403, "FORBIDDEN", `Not authorized to execute transition to '${targetState}'.`);
        }
      }

      if (matchingTransition.permission && globalConfig?.auth?.can) {
        const hasPerm = await globalConfig.auth.can(appContext, matchingTransition.permission, existingRecord);
        if (!hasPerm) {
          throw new ApiError(403, "FORBIDDEN", `Permission '${matchingTransition.permission}' required to transition to '${targetState}'.`);
        }
      }

      if (matchingTransition.guard) {
        const isAllowed = await matchingTransition.guard(appContext, existingRecord);
        if (!isAllowed) {
          throw new ApiError(403, "TRANSITION_GUARD_FAILED", `Transition to '${targetState}' is not permitted by guard condition.`);
        }
      }

      // Check declarative child requirements (requireChildren)
      if (matchingTransition.requireChildren && matchingTransition.requireChildren.length > 0) {
        for (const req of matchingTransition.requireChildren) {
          const rel = config.relations?.many?.find((r: any) => r.name === req.relation);
          if (!rel) {
            throw new ApiError(500, "CONFIG_ERROR", `Relation '${req.relation}' not found in resource '${config.name}' relations.many.`);
          }
          const children: any[] = await adapter.findMany(rel.table, {
            where: (cols: any, { eq }: any) => eq(cols[rel.foreignKey], id),
          }) as any[];

          if (req.minCount !== undefined && children.length < req.minCount) {
            throw new ApiError(
              400,
              "WORKFLOW_REQUIREMENT_FAILED",
              `Transition to '${targetState}' requires at least ${req.minCount} '${req.relation}' (found ${children.length}).`,
              { relation: req.relation, requiredMin: req.minCount, actual: children.length }
            );
          }

          if (req.maxCount !== undefined && children.length > req.maxCount) {
            throw new ApiError(
              400,
              "WORKFLOW_REQUIREMENT_FAILED",
              `Transition to '${targetState}' allows at most ${req.maxCount} '${req.relation}' (found ${children.length}).`,
              { relation: req.relation, requiredMax: req.maxCount, actual: children.length }
            );
          }

          if (req.match) {
            for (const child of children) {
              for (const [matchKey, expectedVal] of Object.entries(req.match)) {
                if (child[matchKey] !== expectedVal) {
                  throw new ApiError(
                    400,
                    "WORKFLOW_REQUIREMENT_FAILED",
                    `Child '${req.relation}' item with id '${child.id}' does not match required ${matchKey}='${expectedVal}' (current: '${child[matchKey]}').`,
                    { relation: req.relation, childId: child.id, field: matchKey, expected: expectedVal, actual: child[matchKey] }
                  );
                }
              }
            }
          }

          if (req.validate) {
            const valResult = await req.validate(children, appContext, existingRecord);
            if (valResult === false || typeof valResult === "string") {
              const errorMsg = typeof valResult === "string" ? valResult : "Child validation failed.";
              throw new ApiError(400, "WORKFLOW_REQUIREMENT_FAILED", errorMsg, { relation: req.relation });
            }
          }
        }
      }

      // Check if other fields in payload are allowed in currentState
      if (!isStateFullyEditable) {
        const allowedFields = stateConfig?.allowFields ?? [];
        const otherFields = Object.keys(body).filter(k => k !== statusField);
        for (const f of otherFields) {
          if (!allowedFields.includes(f)) {
            if (config.fieldViolationStrategy === "reject") {
              throw new ApiError(403, "FIELD_FORBIDDEN", `Field '${f}' cannot be modified while document is in state '${currentState}'.`);
            } else {
              delete body[f];
            }
          }
        }
      }

      // Automatically merge transition fields (e.g. approvedBy, approvedAt)
      if (matchingTransition.fields) {
        const extraFields = typeof matchingTransition.fields === "function"
          ? await matchingTransition.fields(appContext, existingRecord)
          : matchingTransition.fields;
        if (extraFields && typeof extraFields === "object") {
          Object.assign(body, extraFields);
        }
      }

      if (config.workflow.hooks?.beforeTransition) {
        const hookRes = await config.workflow.hooks.beforeTransition(
          { from: currentState, to: targetState, action: matchingTransition.action },
          existingRecord,
          c,
          adapter,
          appContext
        );
        if (hookRes && typeof hookRes === "object") {
          Object.assign(body, hookRes);
        }
      }

      if (config.workflow.hooks?.afterTransition) {
        workflowAfterHook = async () => {
          await config.workflow!.hooks!.afterTransition!(
            { from: currentState, to: targetState, action: matchingTransition.action },
            record,
            c,
            adapter,
            appContext
          );
        };
      }
    }
  }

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
