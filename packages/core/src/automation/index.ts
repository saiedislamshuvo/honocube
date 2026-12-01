// Automation contracts live in @honocube/contracts (RFC 0003 Phase 2.2 —
// core holds no server runtime; import createAutomationEngine from
// @honocube/api).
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
