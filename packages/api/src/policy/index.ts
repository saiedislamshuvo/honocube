import type { ResourceMethodName } from "../kernel/method-registry.js";
import { getUserRoles } from "./roles.js";
import { evaluateFieldRule, sanitizeWritePayload as sanitizeWritePayloadImpl } from "./access/field.js";
import { checkAccess as checkAccessImpl, type AccessCheckOptions } from "./access/permission.js";
import { enforceWorkflowMutation as enforceWorkflowMutationImpl } from "./workflow.js";

/**
 * Builds the policy enforcer for a resource. The returned functions capture
 * the app/resource config so every operation path — single, batch, nested —
 * enforces the same roles, permissions, field rules and workflow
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

  const sanitizeWritePayload = async (
    data: any, appContext: any, existingRecord?: any, hoist?: Map<string, Promise<boolean>>
  ) => sanitizeWritePayloadImpl(config, globalConfig, data, appContext, existingRecord, hoist);

  const checkAccess = async (
    appContext: any,
    action: ResourceMethodName,
    record?: any,
    options?: AccessCheckOptions
  ) => checkAccessImpl(globalConfig, config, appContext, action, record, options);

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
