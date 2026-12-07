import { ApiError } from "../utils/errors.js";
import { getUserRoles } from "./roles.js";

/**
 * Enforces the resource's workflow state rules for a mutation touching one
 * record. Single-row mutations already enforce this inline; batch and toggle
 * routes call this helper so every write path shares the same policy.
 *
 * `fields` lists the field names the mutation writes. Omitting it represents
 * a delete, which is only allowed while the document is in an editable state.
 * Returns the fields a "strip" strategy removed, so a shared batch payload can
 * avoid writing fields a locked record does not permit.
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

  const statusField = config.workflow.field ?? "status";
  const initialStatus = config.workflow.initial ?? "draft";
  const currentState = record[statusField] ?? initialStatus;
  const stateConfig = config.workflow.states?.[currentState];
  const defaultEditableStates = config.workflow.editableStates ?? [initialStatus];
  const isStateFullyEditable = stateConfig
    ? stateConfig.editable === true
    : defaultEditableStates.includes(currentState);

  if (stateConfig?.roles) {
    const userRoles = await getUserRoles(globalConfig, appContext);
    const hasRole = userRoles.some((r) => stateConfig.roles!.includes(r));
    if (!hasRole) {
      throw new ApiError(
        403,
        "WORKFLOW_FORBIDDEN",
        `Not authorized to modify documents in state '${currentState}'.`
      );
    }
  }

  if (isStateFullyEditable) return stripped;

  if (fields === undefined) {
    throw new ApiError(
      403,
      "WORKFLOW_LOCKED",
      `Document in state '${currentState}' is locked and cannot be deleted.`
    );
  }

  const allowedFields = stateConfig?.allowFields ?? [];
  if (allowedFields.length === 0) {
    throw new ApiError(
      403,
      "WORKFLOW_LOCKED",
      `Document in state '${currentState}' is locked and cannot be modified.`
    );
  }

  for (const field of fields) {
    if (field === statusField) continue;
    if (!allowedFields.includes(field)) {
      if (config.fieldViolationStrategy === "reject") {
        throw new ApiError(
          403,
          "FIELD_FORBIDDEN",
          `Field '${field}' cannot be modified while document is in state '${currentState}'.`
        );
      }
      stripped.add(field);
    }
  }
  return stripped;
}
