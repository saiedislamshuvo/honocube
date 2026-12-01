/**
 * @honocube/automation — low-code workflow automation.
 *
 * Port-first: rules and runs behind AutomationRuleStore/AutomationRunStore;
 * action side-effects through recordCreator/fetchFn ports.
 * (RFC 0002 §3.1, RFC 0003 Phase 3.5.)
 */

export {
  createAutomationFeature,
  createAutomationEngine,
  createMemoryAutomationRuleStore,
  createMemoryAutomationRunStore,
} from "./feature.js";
export type {
  AutomationFeatureOptions,
  AutomationEngineExOptions,
  AutomationRuleStore,
  AutomationRunStore,
} from "./feature.js";

export type {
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
  Feature,
  FeatureContext,
} from "@honocube/contracts";
