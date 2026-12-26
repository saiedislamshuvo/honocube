import { ApiError } from "../utils/errors.js";
import { enforceWorkflowRoles, stripDisallowedFields, resolveTransition, resolveTransitionByAction } from "./workflow.js";
import { getUserRoles } from "./roles.js";
import { createPermissionChecker } from "../policy/auth-permission.js";

/** Outcome of evaluating a mutation against its current workflow state. */
export interface WorkflowEvaluation {
  currentState: string;
  targetState?: string;
  isTransitionAttempted: boolean;
  matchingTransition?: any;
  action?: string;
  reason?: string;
  afterTransition?: (record?: any) => Promise<void>;
  /** Posting hook bound to the execution transaction: (writtenRecord, tx). */
  transactionalAfterTransition?: (record: any, tx: any) => Promise<void>;
}

/** Workflow hooks and transition requirements for a single update. */
export async function evaluateWorkflowUpdate(
  globalConfig: any,
  config: any,
  existingRecord: any,
  body: any,
  appContext: any,
  adapter: any,
  c: any,
  record?: any,
  recordId?: string | number,
  options?: { action?: string; reason?: string; expectedState?: string },
): Promise<WorkflowEvaluation> {
  if (!config.workflow) {
    return { currentState: "", targetState: undefined, isTransitionAttempted: false };
  }
  const statusField = config.workflow.field ?? "status";
  const initialStatus = config.workflow.initial ?? "draft";
  const currentState = existingRecord[statusField] ?? initialStatus;
  if (options?.expectedState !== undefined && options.expectedState !== currentState) {
    throw new ApiError(
      409, "WORKFLOW_STATE_CHANGED",
      `Expected state '${options.expectedState}' but document is in state '${currentState}'.`,
      { expectedState: options.expectedState, currentState }
    );
  }
  // Explicit named-action surface (POST /:id/transition): the action name
  // is the identity, the target state comes from config, never the payload.
  const explicitTransition = options?.action
    ? resolveTransitionByAction(config.workflow, currentState, options.action)
    : undefined;
  if (explicitTransition) body[statusField] = explicitTransition.to;
  const targetState = body[statusField];
  const isTransitionAttempted = explicitTransition
    ? true
    : targetState !== undefined && targetState !== currentState;
  const stateConfig = config.workflow.states?.[currentState];
  const editableStates = config.workflow.editableStates ?? [initialStatus];
  const isStateFullyEditable = stateConfig ? stateConfig.editable === true : editableStates.includes(currentState);

  await enforceWorkflowRoles(globalConfig, stateConfig, appContext, currentState);
  const matchingTransition = explicitTransition ?? resolveTransition(config.workflow, currentState, targetState);
  let afterTransition: (() => Promise<void>) | undefined;
  if (!isTransitionAttempted) {
    if (!isStateFullyEditable && (stateConfig?.allowFields ?? []).length === 0) {
      throw new ApiError(403, "WORKFLOW_LOCKED", `Document in state '${currentState}' is locked and cannot be modified.`);
    }
    stripDisallowedFields(config, { ...stateConfig, currentState }, body, statusField, currentState);
    return { currentState, targetState, isTransitionAttempted, matchingTransition: undefined, afterTransition };
  }

  if (matchingTransition.roles) {
    const userRoles = await getUserRoles(globalConfig, appContext);
    if (!userRoles.some((r: string) => matchingTransition.roles!.includes(r))) {
      throw new ApiError(403, "FORBIDDEN", `Not authorized to execute transition to '${targetState}'.`);
    }
  }
  if (matchingTransition.permission) {
    const hasPermission = await createPermissionChecker(globalConfig)(appContext, matchingTransition.permission, existingRecord);
    if (!hasPermission) {
      throw new ApiError(403, "FORBIDDEN", `Permission '${matchingTransition.permission}' required to transition to '${targetState}'.`);
    }
  }
  if (matchingTransition.guard) {
    const isAllowed = await matchingTransition.guard(appContext, existingRecord);
    if (!isAllowed) {
      throw new ApiError(403, "TRANSITION_GUARD_FAILED", `Transition to '${targetState}' is not permitted by guard condition.`);
    }
  }

  if (matchingTransition.requireReason && (!options?.reason || !String(options.reason).trim())) {
    throw new ApiError(400, "WORKFLOW_REASON_REQUIRED", `Workflow action '${matchingTransition.action}' requires a reason.`, { action: matchingTransition.action });
  }

  if (matchingTransition.requireChildren) {
    for (const requirement of matchingTransition.requireChildren) {
      const relation = config.relations?.many?.find((r: any) => r.name === requirement.relation);
      if (!relation) throw new ApiError(500, "CONFIG_ERROR", `Relation '${requirement.relation}' not found.`);
      const children: any[] = await adapter.findMany(relation.table, {
        where: (cols: any, { eq }: any) => eq(cols[relation.foreignKey], recordId ?? c.req.param("id")),
      });
      if (requirement.minCount !== undefined && children.length < requirement.minCount) {
        throw new ApiError(400, "WORKFLOW_REQUIREMENT_FAILED", `Transition requires at least ${requirement.minCount} '${requirement.relation}' (found ${children.length}).`, { relation: requirement.relation, requiredMin: requirement.minCount, actual: children.length });
      }
      if (requirement.maxCount !== undefined && children.length > requirement.maxCount) {
        throw new ApiError(400, "WORKFLOW_REQUIREMENT_FAILED", `Transition allows at most ${requirement.maxCount} '${requirement.relation}' (found ${children.length}).`, { relation: requirement.relation, requiredMax: requirement.maxCount, actual: children.length });
      }
      if (requirement.match) {
        for (const child of children) {
          for (const [matchKey, expectedVal] of Object.entries(requirement.match)) {
            if (child[matchKey] !== expectedVal) {
              throw new ApiError(400, "WORKFLOW_REQUIREMENT_FAILED", `Child '${requirement.relation}' item does not match required ${matchKey}='${expectedVal}'.`, { relation: requirement.relation, childId: child.id, field: matchKey, expected: expectedVal, actual: child[matchKey] });
            }
          }
        }
      }
      if (requirement.validate) {
        const valResult = await requirement.validate(children, appContext, existingRecord);
        if (valResult === false || typeof valResult === "string") {
          throw new ApiError(400, "WORKFLOW_REQUIREMENT_FAILED", typeof valResult === "string" ? valResult : "Child validation failed.", { relation: requirement.relation });
        }
      }
    }
  }

  stripDisallowedFields(config, { ...stateConfig, currentState }, body, statusField, currentState);
  if (matchingTransition.fields) {
    const extraFields = typeof matchingTransition.fields === "function"
      ? await matchingTransition.fields(appContext, existingRecord)
      : matchingTransition.fields;
    if (extraFields && typeof extraFields === "object") Object.assign(body, extraFields);
  }

  if (config.workflow.hooks?.beforeTransition) {
    const hookRes = await config.workflow.hooks.beforeTransition(
      { from: currentState, to: targetState, action: matchingTransition.action, reason: options?.reason }, existingRecord, c, adapter, appContext,
    );
    if (hookRes && typeof hookRes === "object") Object.assign(body, hookRes);
  }
  let transactionalAfterTransition: WorkflowEvaluation["transactionalAfterTransition"];
  if (config.workflow.hooks?.transactionalAfterTransition) {
    // Bound here, invoked by the pipeline inside the write
    // transaction after update/relations/cascade/outbox persistence.
    // The tx adapter only exists at execution time, so it is passed
    // in by the caller; everything else matches afterTransition's
    // argument shape.
    transactionalAfterTransition = async (writtenRecord: any, tx: any) => {
      await config.workflow.hooks.transactionalAfterTransition!(
        { from: currentState, to: targetState, action: matchingTransition.action, reason: options?.reason },
        writtenRecord ?? record, c, tx, appContext
      );
    };
  }
  if (config.workflow.hooks?.afterTransition) {
    afterTransition = async (writtenRecord?: any) => {
      await config.workflow.hooks.afterTransition!(
        { from: currentState, to: targetState, action: matchingTransition.action, reason: options?.reason },
        writtenRecord ?? record, c, adapter, appContext
      );
    };
  }

  return { currentState, targetState, isTransitionAttempted, matchingTransition, action: matchingTransition?.action, reason: options?.reason, afterTransition, transactionalAfterTransition };
}

