// Automation contracts live in @honocube/contracts (RFC 0003 Phase 2.1).
// The engine factory is server runtime — it will be removed from core in
// Phase 2.2 (import it from @honocube/api until then).
export {
  createAutomationEngine,
} from "@honocube/api";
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
} from "@honocube/contracts";
