/**
 * @honocube/automation — low-code workflow automation.
 *
 * Port-first: rules and runs behind AutomationRuleStore/AutomationRunStore;
 * action side-effects through recordCreator/fetchFn ports.
 * (RFC 0002 §3.1, RFC 0003 Phase 3.5.)
 */

export {
  createAutomationPlugin,
  createAutomationEngine,
  createMemoryAutomationRuleStore,
  createMemoryAutomationRunStore,
} from "./plugin.js";
export type {
  AutomationPluginOptions,
  AutomationEngineExOptions,
  AutomationRuleStore,
  AutomationRunStore,
} from "./plugin.js";

export type {
  OutboundUrlOptions,
  AutomationTriggerEvent,
  AutomationActionType,
  AutomationCondition,
  AutomationActionConfig,
  AutomationRule,
  AutomationActionResult,
  AutomationExecutionResult,
  ActionHandler,
  AutomationEngineOptions,
  AutomationEngine,
  Plugin,
  PluginContext,
} from "@honocube/contracts";
