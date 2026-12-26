/**
 * Screen prop types for the automation plugin UI. They live with the
 * screens (one package per plugin), not in headless @honocube/core
 * or in @honocube/app.
 */
import type { AutomationRule, AutomationExecutionResult } from "@honocube/contracts";

export interface AutomationRuleDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  rule?: Partial<AutomationRule>;
  availableResources?: string[];
  onSaveRule?: (rule: AutomationRule) => void | Promise<void>;
  isSaving?: boolean;
}

export interface AutomationHistoryViewProps {
  logs?: AutomationExecutionResult[];
  onClearLogs?: () => void;
  isLoading?: boolean;
  className?: string;
}
