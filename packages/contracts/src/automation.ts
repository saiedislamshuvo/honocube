/**
 * Workflow automation contracts — the engine implementation lives in
 * `@honocube/api`.
 */

import type { RealtimeEvent } from "./realtime.js";
import type { ConditionOperator } from "./notifications.js";
import type { OutboundUrlOptions } from "./outbound-url.js";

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
    data: Record<string, unknown>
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
}

export interface AutomationEngine {
  addRule(rule: AutomationRule): AutomationRule | Promise<AutomationRule>;
  getRules(resource?: string): AutomationRule[] | Promise<AutomationRule[]>;
  getRule(id: string): (AutomationRule | undefined) | Promise<AutomationRule | undefined>;
  updateRule(id: string, updates: Partial<AutomationRule>): (AutomationRule | undefined) | Promise<AutomationRule | undefined>;
  removeRule(id: string): boolean | Promise<boolean>;
  registerActionHandler(type: AutomationActionType | string, handler: ActionHandler): void;
  getExecutionLogs(limit?: number): AutomationExecutionResult[] | Promise<AutomationExecutionResult[]>;
  clearExecutionLogs(): void | Promise<void>;
  processEvent(event: RealtimeEvent): Promise<AutomationExecutionResult[]>;
  testRule(
    rule: AutomationRule,
    mockPayload: any
  ): {
    matched: boolean;
    actionsToRun: Array<{ action: AutomationActionConfig; preview?: any }>;
  };
}
