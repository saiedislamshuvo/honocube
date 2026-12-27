/**
 * Workflow automation contracts — the engine implementation lives in
 * `@honocube/api`.
 */

import type { RealtimeEvent } from "./realtime.js";
import type { ConditionOperator } from "./notifications.js";
import type { OutboundUrlOptions } from "./outbound-url.js";
import type { PluginTenantScope, PluginTenancyOptions } from "./plugin-tenant.js";
import type { RuntimeKind, RuntimeStateConfig } from "./memory-store.js";
import type { Jobs } from "./jobs.js";

export type AutomationTriggerEvent =
  | "create"
  | "update"
  | "delete"
  | "state_change"
  | "*";

export type AutomationActionType =
  | "update_field"
  | "send_notification"
  | "webhook_post"
  | "create_record"
  | "log_activity";

export interface AutomationCondition {
  operator: ConditionOperator;
  field: string;
  value?: any;
}

export interface AutomationActionConfig {
  type: AutomationActionType;
  target?: string; // Field name for update_field, webhook URL, target collection for create_record
  value?: any; // New value, or JSON payload template
  options?: Record<string, any>;
  /**
   * Delay before this action runs, ms. Delayed actions run through
   * background jobs (`AutomationEngineOptions.jobs` +
   * `createAutomationActionJob` from `@honocube/automation`); without
   * a jobs client the action fails honestly — it never runs
   * immediately pretending the delay was honoured. Mutually
   * exclusive with `runAt`.
   */
  delayMs?: number;
  /** ISO time this action should run at. See `delayMs`. */
  runAt?: string;
}

/**
 * One AND/OR group of conditions. Groups let a rule express
 * "(status = paid AND total > 100) OR (vip = true)": conditions
 * inside a group combine with `matchAll` (default AND), groups
 * combine with the rule's `conditionGroupsMatchAll` (default AND).
 */
export interface AutomationConditionGroup {
  matchAll?: boolean; // default true (AND)
  conditions: AutomationCondition[];
}

export interface AutomationRule {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  resource: string; // Target resource or "*"
  event: AutomationTriggerEvent;
  fromState?: string;
  toState?: string;
  conditions?: AutomationCondition[];
  matchAll?: boolean; // default true (AND)
  /**
   * AND/OR condition groups, evaluated in addition to the flat
   * `conditions` (both must pass). Empty groups are ignored.
   */
  conditionGroups?: AutomationConditionGroup[];
  /** How groups combine. Default true (AND). */
  conditionGroupsMatchAll?: boolean;
  actions: AutomationActionConfig[];
  tenantId?: string;
}

export interface AutomationActionResult {
  action: AutomationActionConfig;
  status: "success" | "failure";
  result?: any;
  error?: string;
}

export interface AutomationExecutionResult {
  id: string;
  ruleId: string;
  ruleName: string;
  triggerEvent: string;
  resource: string;
  recordId?: string | number;
  status: "success" | "failure" | "skipped";
  timestamp: number;
  actionsExecuted: number;
  actionDetails: AutomationActionResult[];
  tenantId?: string;
}

export type ActionHandler = (
  action: AutomationActionConfig,
  context: {
    event: RealtimeEvent;
    record: any;
    rule: AutomationRule;
  }
) => Promise<any> | any;

export interface AutomationEngineOptions {
  eventBus?: any;
  /** `@honocube/notifications` engine; send_notification dispatches per-user through its notify(). */
  notificationEngine?: any;
  initialRules?: AutomationRule[];
  actionHandlers?: Record<string, ActionHandler>;
  maxLogsLimit?: number;
  /**
   * Port used by the default `create_record` action. Wire this to your
   * resource APIs to create real records. Without it, `create_record`
   * refuses honestly instead of pretending to succeed.
   */
  recordCreator?: (
    collection: string,
    data: Record<string, unknown>,
    context?: { tenantId?: string; rule: AutomationRule }
  ) => Promise<any> | any;
  /**
   * Fetch implementation for the default `webhook_post` action.
   * Defaults to `globalThis.fetch`.
   */
  fetchFn?: typeof fetch;
  /**
   * Operator-owned SSRF egress policy for the default `webhook_post`
   * action (https-only by default, private/reserved destinations
   * denied, optional host allowlist / DNS resolver port, timeout and
   * response-body cap). Rule authors cannot widen it via action options.
   */
  outbound?: OutboundUrlOptions;
  /**
   * Tenant isolation mode (C4/H7). Default multi: a rule fires only for
   * events whose tenant equals the rule's tenant. `{ mode: "single" }`
   * maps tenant-less events to the single bucket.
   */
  tenancy?: PluginTenancyOptions;
  /**
   * Background jobs client for delayed/scheduled actions
   * (`action.delayMs` / `action.runAt`). Register
   * `createAutomationActionJob({ engine })` from
   * `@honocube/automation` on the consumer side. Without it,
   * delayed actions fail honestly instead of running immediately.
   */
  jobs?: Jobs;
  /** Declared deployment shape (P0.6): implicit memory rule/run stores
   * throw at startup under "workers"/"node-multi". See memory-store. */
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
}

export interface AutomationEngine {
  // Scope arguments are optional on this trusted in-process facade:
  // omitted means the explicit system scope (operator code). Plugin
  // routes always pass the caller's tenant scope, so a tenant admin can
  // never read/update/delete another tenant's rule.
  addRule(rule: AutomationRule, scope?: PluginTenantScope): AutomationRule | Promise<AutomationRule>;
  getRules(resource?: string, scope?: PluginTenantScope): AutomationRule[] | Promise<AutomationRule[]>;
  getRule(id: string, scope?: PluginTenantScope): (AutomationRule | undefined) | Promise<AutomationRule | undefined>;
  updateRule(id: string, updates: Partial<AutomationRule>, scope?: PluginTenantScope): (AutomationRule | undefined) | Promise<AutomationRule | undefined>;
  removeRule(id: string, scope?: PluginTenantScope): boolean | Promise<boolean>;
  registerActionHandler(type: AutomationActionType | string, handler: ActionHandler): void;
  getExecutionLogs(limit?: number, scope?: PluginTenantScope): AutomationExecutionResult[] | Promise<AutomationExecutionResult[]>;
  clearExecutionLogs(scope?: PluginTenantScope): void | Promise<void>;
  processEvent(event: RealtimeEvent): Promise<AutomationExecutionResult[]>;
  /**
   * Runs one delayed action when its job fires. Re-loads the rule:
   * a deleted/disabled rule, or a tenant mismatch between rule and
   * payload, skips honestly instead of acting on a stale snapshot.
   */
  executeDelayedAction(
    payload: AutomationDelayedActionPayload
  ): Promise<AutomationActionResult>;
  testRule(
    rule: AutomationRule,
    mockPayload: any
  ): {
    matched: boolean;
    actionsToRun: Array<{ action: AutomationActionConfig; preview?: any }>;
  };
}

/** Payload of the `automation.action` job (delayed/scheduled actions). */
export interface AutomationDelayedActionPayload {
  ruleId: string;
  action: AutomationActionConfig;
  event: RealtimeEvent;
  record: any;
  tenantId?: string;
}
