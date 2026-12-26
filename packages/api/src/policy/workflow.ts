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
  const matching = normalizeWorkflowTransitions(workflow).find((transition: any) => {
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
 * Applies state and field policy to one mutation. Batch routes use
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

/**
 * Normalized workflow transitions with action-name identity (epic #384
 * phase 5). Two config shapes are supported:
 * - `actions: { approve: { from, to, roles, guard, ... } }` — the key is
 *   the action name, so e.g. `approve` and `force-approve` can both target
 *   the same state with different roles/guards.
 * - legacy `transitions: [{ from, to, action?, ... }]` — an unnamed legacy
 *   transition is addressable by its target state name.
 */
export function normalizeWorkflowTransitions(workflow: any): any[] {
  if (!workflow) return [];
  const fromActions = Object.entries(workflow.actions ?? {}).map(([action, def]: [string, any]) => ({
    ...def,
    action,
  }));
  const fromArray = (workflow.transitions ?? []).map((t: any) => ({
    ...t,
    action: t.action ?? t.to,
  }));
  return [...fromActions, ...fromArray];
}

function transitionFromMatches(transition: any, currentState: string): boolean {
  if (transition.from === "*") return true;
  if (Array.isArray(transition.from)) return transition.from.includes(currentState);
  return transition.from === currentState;
}

/** Resolves a named action valid from the current state, or throws. */
export function resolveTransitionByAction(workflow: any, currentState: string, action: string): any {
  const transitions = normalizeWorkflowTransitions(workflow);
  const named = transitions.filter((t) => t.action === action);
  if (named.length === 0) {
    throw new ApiError(400, "UNKNOWN_WORKFLOW_ACTION", `Unknown workflow action '${action}'.`, {
      action,
      allowedActions: transitions.filter((t) => transitionFromMatches(t, currentState)).map((t) => t.action),
    });
  }
  const matching = named.find((t) => transitionFromMatches(t, currentState));
  if (!matching) {
    throw new ApiError(
      409, "INVALID_TRANSITION",
      `Workflow action '${action}' cannot be executed from state '${currentState}'.`,
      { action, currentState }
    );
  }
  return matching;
}

/**
 * Server-computed actions the caller may execute on this record right now:
 * from-state matches and roles/permission/guard all pass. Used by the
 * detail response so frontends render buttons from server truth instead of
 * duplicating the machine.
 */
export async function allowedWorkflowActions(
  globalConfig: any, config: any, record: any, appContext: any
): Promise<string[]> {
  if (!config.workflow) return [];
  const { currentState } = resolveWorkflowState(config.workflow, record);
  const { createPermissionChecker } = await import("../policy/auth-permission.js");
  const allowed: string[] = [];
  for (const transition of normalizeWorkflowTransitions(config.workflow)) {
    if (!transitionFromMatches(transition, currentState)) continue;
    if (transition.roles) {
      const userRoles = await getUserRoles(globalConfig, appContext);
      if (!userRoles.some((r: string) => transition.roles.includes(r))) continue;
    }
    if (transition.permission) {
      const ok = await createPermissionChecker(globalConfig)(appContext, transition.permission, record);
      if (!ok) continue;
    }
    if (transition.guard) {
      try {
        if (!(await transition.guard(appContext, record))) continue;
      } catch {
        continue;
      }
    }
    if (!allowed.includes(transition.action)) allowed.push(transition.action);
  }
  return allowed;
}
