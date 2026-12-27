/**
 * Workflow automation contracts — the engine implementation lives in
 * `@honocube/api`.
 */

import type { RealtimeEvent } from "./realtime.js";
import type { ConditionOperator } from "./notifications.js";
import type { OutboundUrlOptions } from "./outbound-url.js";
import type { PluginTenantScope, PluginTenancyOptions } from "./plugin-tenant.js";
import type { RuntimeKind, RuntimeStateConfig } from "./memory-store.js";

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
  testRule(
    rule: AutomationRule,
    mockPayload: any
  ): {
    matched: boolean;
    actionsToRun: Array<{ action: AutomationActionConfig; preview?: any }>;
  };
}
