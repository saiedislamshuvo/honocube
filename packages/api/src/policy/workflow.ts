import { ApiError } from "../utils/errors.js";
import { getUserRoles } from "./roles.js";

/** The workflow machine's current state and its field permissions. */
export function resolveWorkflowState(workflow: any, record: any) {
  const statusField = workflow.field ?? "status";
  const initialStatus = workflow.initial ?? "draft";
  const currentState = record[statusField] ?? initialStatus;
  const stateConfig = workflow.states?.[currentState];
  const editableStates = workflow.editableStates ?? [initialStatus];
  const isStateFullyEditable = stateConfig
    ? stateConfig.editable === true
    : editableStates.includes(currentState);
  return { statusField, currentState, stateConfig, isStateFullyEditable };
}

/** State and role guards shared by every workflow write path. */
export async function enforceWorkflowRoles(globalConfig: any, stateConfig: any, appContext: any, currentState: string): Promise<void> {
  if (!stateConfig?.roles) return;
  const userRoles = await getUserRoles(globalConfig, appContext);
  if (!userRoles.some((r) => stateConfig.roles!.includes(r))) {
    throw new ApiError(403, "WORKFLOW_FORBIDDEN", `Not authorized to modify documents in state '${currentState}'.`);
  }
}

/** Removes or rejects fields the current workflow state forbids. */
export function stripDisallowedFields(config: any, stateConfig: any, body: any, statusField: string, currentState: string): void {
  const allowedFields = stateConfig?.allowFields ?? [];
  if (allowedFields.length === 0) return;
  for (const field of Object.keys(body)) {
    if (field === statusField) continue;
    if (!allowedFields.includes(field)) {
      if (config.fieldViolationStrategy === "reject") {
        throw new ApiError(403, "FIELD_FORBIDDEN", `Field '${field}' cannot be modified while document is in state '${currentState}'.`);
      }
      delete body[field];
    }
  }
}

/** Resolves the transition permitted for this state/payload. */
export function resolveTransition(workflow: any, currentState: string, targetState: string): any {
  if (targetState === undefined || targetState === currentState) return undefined;
  const matching = workflow.transitions.find((transition: any) => {
    if (transition.to !== targetState) return false;
    if (transition.from === "*") return true;
    if (Array.isArray(transition.from)) return transition.from.includes(currentState);
    return transition.from === currentState;
  });
  if (!matching) {
    throw new ApiError(400, "INVALID_TRANSITION", `Cannot transition document from '${currentState}' to '${targetState}'.`);
  }
  return matching;
}

/**
 * Applies state and field policy to one mutation. Batch and toggle routes use
 * this identical operation instead of maintaining a separate inline guard.
 */
export async function enforceWorkflowMutation(
  globalConfig: any,
  config: any,
  record: any,
  appContext: any,
  fields?: string[]
): Promise<Set<string>> {
  const stripped = new Set<string>();
  if (!config.workflow) return stripped;
  const { statusField, currentState, stateConfig, isStateFullyEditable } = resolveWorkflowState(config.workflow, record);
  await enforceWorkflowRoles(globalConfig, stateConfig, appContext, currentState);
  if (isStateFullyEditable) return stripped;

  if (fields === undefined) {
    throw new ApiError(403, "WORKFLOW_LOCKED", `Document in state '${currentState}' is locked and cannot be deleted.`);
  }
  const allowedFields = stateConfig?.allowFields ?? [];
  if (allowedFields.length === 0) {
    throw new ApiError(403, "WORKFLOW_LOCKED", `Document in state '${currentState}' is locked and cannot be modified.`);
  }
  for (const field of fields) {
    if (field === statusField) continue;
    if (!allowedFields.includes(field)) {
      if (config.fieldViolationStrategy === "reject") {
        throw new ApiError(403, "FIELD_FORBIDDEN", `Field '${field}' cannot be modified while document is in state '${currentState}'.`);
      }
      stripped.add(field);
    }
  }
  return stripped;
}
