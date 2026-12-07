import { getUserRoles } from "./roles.js";
import { evaluateFieldRule, sanitizeWritePayload as sanitizeWritePayloadImpl } from "./access/field.js";
import { checkAccess as checkAccessImpl } from "./access/permission.js";
import { enforceWorkflowMutation as enforceWorkflowMutationImpl } from "./workflow.js";

/**
 * Builds the policy enforcer for a resource. The returned functions capture
 * the app/resource config so every operation path — single, batch, nested,
 * toggle — enforces the same roles, permissions, field rules and workflow
 * state. This is the security surface: extracting it keeps the invariants
 * in one reviewable place.
 *
 * Implementation split follows the approved layout:
 * - policy/roles.ts: role projection
 * - policy/access/permission.ts: resource-level authorization
 * - policy/access/field.ts: field-level write rules and sanitization
 * - policy/workflow.ts: workflow state locking
 * - policy/concurrency.ts: optimistic concurrency helpers
 */
export function createPolicyEnforcer(globalConfig: any, config: any) {
  const getUserRolesImpl = async (appContext: any): Promise<string[]> => getUserRoles(globalConfig, appContext);

  const evaluateFieldRuleImpl = async (
    rule: boolean | string | string[] | ((appContext: any, record?: any) => boolean | Promise<boolean>),
    appContext: any,
    record?: any
  ): Promise<boolean> => evaluateFieldRule(rule, globalConfig, appContext, record);

  const sanitizeWritePayload = async (data: any, appContext: any, existingRecord?: any) =>
    sanitizeWritePayloadImpl(config, globalConfig, data, appContext, existingRecord);

  const checkAccess = async (
    appContext: any,
    action:
      | "list"
      | "detail"
      | "create"
      | "update"
      | "delete"
      | "batch-update"
      | "batch-delete"
      | "import-preview"
      | "import-execute"
      | "import-template"
      | "aggregate",
    record?: any
  ) => checkAccessImpl(globalConfig, config, appContext, action, record);

  const enforceWorkflowMutation = async (
    record: any,
    appContext: any,
    fields?: string[]
  ): Promise<Set<string>> =>
    enforceWorkflowMutationImpl(globalConfig, config, record, appContext, fields);

  return {
    getUserRoles: getUserRolesImpl,
    evaluateFieldRule: evaluateFieldRuleImpl,
    sanitizeWritePayload,
    checkAccess,
    enforceWorkflowMutation
  };
}
