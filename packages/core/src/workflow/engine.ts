import type { WorkflowConfig, WorkflowState, WorkflowTransition } from "./config-types.js";
import type { AvailableTransition, WorkflowStateMeta } from "./types.js";
import { toHumanLabel } from "../utils/format.js";

/** Status column for a workflow (backend default: "status"). */
export function workflowField(workflow: WorkflowConfig<any> | undefined): string {
  return workflow?.field || "status";
}

/**
 * Normalizes both workflow shapes to named transitions: the backend
 * `actions` record (preferred), the legacy frontend `transitions` record,
 * and the backend `transitions` array (unnamed entries are addressable by
 * target state, exactly as on the transition endpoint).
 */
export function workflowTransitions<TRecord = Record<string, unknown>>(
  workflow: WorkflowConfig<TRecord> | undefined
): Array<{ name: string; transition: WorkflowTransition<TRecord> }> {
  if (!workflow) return [];
  const out: Array<{ name: string; transition: WorkflowTransition<TRecord> }> = [];
  if (workflow.actions) {
    for (const [name, transition] of Object.entries(workflow.actions)) {
      out.push({ name, transition });
    }
  }
  if (Array.isArray(workflow.transitions)) {
    for (const transition of workflow.transitions) {
      out.push({ name: transition.action || transition.to, transition });
    }
  } else if (workflow.transitions) {
    for (const [name, transition] of Object.entries(workflow.transitions)) {
      out.push({ name, transition });
    }
  }
  return out;
}

function stateConfigOf(
  workflow: WorkflowConfig<any> | undefined,
  stateName: string
): Omit<WorkflowState, "name"> | undefined {
  const states = workflow?.states;
  if (!states) return undefined;
  if (Array.isArray(states)) {
    const found = states.find((s) =>
      typeof s === "string" ? s === stateName : s?.name === stateName
    );
    return typeof found === "object" && found !== null ? found : undefined;
  }
  return states[stateName];
}

/**
 * Resolves current workflow state string from record or workflow initial fallback.
 */
export function getCurrentWorkflowState(
  workflow: WorkflowConfig<any> | undefined,
  record: Record<string, any>
): string {
  if (!workflow) return "";
  const val = record?.[workflowField(workflow)];
  if (typeof val === "string" && val.trim() !== "") {
    return val;
  }
  return workflow.initial || "draft";
}

/**
 * Checks whether regular field editing is frozen in the record's state:
 * legacy `locked` list, backend `editableStates` (anything outside is
 * locked), or a per-state `editable: false` rule.
 */
export function isRecordLocked(
  workflow: WorkflowConfig<any> | undefined,
  record: Record<string, any>
): boolean {
  if (!workflow) return false;
  const current = getCurrentWorkflowState(workflow, record);
  if (Array.isArray(workflow.locked) && workflow.locked.includes(current)) {
    return true;
  }
  if (Array.isArray(workflow.editableStates)) {
    return !workflow.editableStates.includes(current);
  }
  const state = stateConfigOf(workflow, current);
  if (state && state.editable === false) return true;
  return false;
}

/**
 * Resolves metadata (label, styling, locked flag) for a given workflow state.
 */
export function getStateMetadata(
  workflow: WorkflowConfig<any> | undefined,
  stateName: string
): WorkflowStateMeta {
  const isLocked = workflow
    ? isRecordLocked(workflow, { [workflowField(workflow)]: stateName })
    : false;
  const fallbackLabel = stateName ? toHumanLabel(stateName) : "Draft";
  const state = stateConfigOf(workflow, stateName);

  if (state) {
    return {
      ...state,
      name: stateName,
      label: state.label || fallbackLabel,
      variant: state.variant || "default",
      isLocked,
    };
  }

  return {
    name: stateName,
    label: fallbackLabel,
    variant: "default",
    isLocked,
  };
}

/**
 * Computes the workflow actions the UI may offer from the record's state.
 *
 * When the record came from a detail response it carries the server's
 * `allowedActions` — that list is authoritative (roles, permissions, and
 * guards were already evaluated server-side) and filters everything else.
 * Without it, transitions are filtered locally by source state, role
 * (`roles` backend shape or legacy `role`), and `canExecute`.
 */
export function getAvailableTransitions<TRecord = Record<string, unknown>>(
  workflow: WorkflowConfig<TRecord> | undefined,
  record: Record<string, any>,
  user?: Record<string, unknown>
): AvailableTransition<TRecord>[] {
  if (!workflow) return [];

  const current = getCurrentWorkflowState(workflow, record);
  const allowedActions = Array.isArray(record?.allowedActions)
    ? (record.allowedActions as unknown[]).map(String)
    : undefined;
  const result: AvailableTransition<TRecord>[] = [];

  for (const { name, transition } of workflowTransitions(workflow)) {
    if (allowedActions && !allowedActions.includes(name)) {
      continue;
    }

    const fromList = Array.isArray(transition.from)
      ? transition.from
      : [transition.from];
    if (!fromList.includes(current) && !fromList.includes("*")) {
      continue;
    }

    // Server-evaluated allowedActions already applied role/permission/
    // guard rules; local role checks only run without that evidence.
    if (!allowedActions) {
      const allowedRoles = transition.roles
        ? [...transition.roles]
        : transition.role
          ? Array.isArray(transition.role)
            ? [...transition.role]
            : [transition.role]
          : undefined;
      if (allowedRoles) {
        const userRoles: string[] = [];
        if (user?.role) userRoles.push(String(user.role));
        if (Array.isArray(user?.roles)) {
          userRoles.push(...user.roles.map(String));
        }
        if (!allowedRoles.some((r) => userRoles.includes(r))) {
          continue;
        }
      }

      if (typeof transition.canExecute === "function") {
        try {
          if (!transition.canExecute({ record: record as TRecord, user })) {
            continue;
          }
        } catch {
          continue;
        }
      }
    }

    result.push({
      ...transition,
      name,
      label: transition.label || toHumanLabel(name || transition.to),
      variant: transition.variant || "default",
    });
  }

  // Server allows an action the frontend config does not declare: still
  // offer it (label from the action name) rather than hiding a real
  // operation. Target state is unknown locally; execution sends the
  // action name and the server resolves it.
  if (allowedActions) {
    for (const name of allowedActions) {
      if (!result.some((t) => t.name === name)) {
        result.push({
          name,
          from: current,
          to: "",
          label: toHumanLabel(name),
          variant: "default",
        });
      }
    }
  }

  return result;
}

export type KanbanMovePlan =
  | { kind: "transition"; action: string; requireReason: boolean }
  | { kind: "patch" }
  | { kind: "blocked"; reason: string };

/**
 * Decides how a kanban drag between columns is executed. Grouping
 * by the workflow status field means the drag is a workflow
 * transition (never a status PATCH around guards/roles/hooks);
 * no declared transition — or a workflow whose transition method
 * the frontend does not mirror — blocks the move with a reason.
 * Any other grouping field PATCHes as a plain field update.
 */
export function kanbanMovePlan(
  collection: {
    workflow?: WorkflowConfig<any>;
    methods?: string[];
  },
  groupByField: string,
  fromColumn: string,
  targetColumn: string,
  hasTransitionMethod: boolean
): KanbanMovePlan {
  const workflow = collection.workflow;
  if (!workflow || workflowField(workflow) !== groupByField) {
    return { kind: "patch" };
  }
  const match = workflowTransitions(workflow).find(
    ({ transition }) =>
      transition.to === targetColumn &&
      (Array.isArray(transition.from)
        ? transition.from.includes(fromColumn) || transition.from.includes("*")
        : transition.from === fromColumn || transition.from === "*")
  );
  if (!match) {
    return {
      kind: "blocked",
      reason: `No workflow transition from "${toHumanLabel(fromColumn)}" to "${toHumanLabel(targetColumn)}".`,
    };
  }
  if (!hasTransitionMethod) {
    return {
      kind: "blocked",
      reason:
        "This collection has a workflow but does not mirror the transition method; drag is disabled rather than PATCHing status.",
    };
  }
  return {
    kind: "transition",
    action: match.name,
    requireReason: Boolean(match.transition.requireReason),
  };
}
