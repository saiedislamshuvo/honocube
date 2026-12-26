import type { FieldConfig } from "./field-types.js";
import type { WorkflowConfig } from "../workflow/config-types.js";
import type { FieldCapabilityState } from "./types.js";
import { isRecordLocked } from "../workflow/engine.js";

/**
 * Evaluates dynamic visibility, disabled, read-only, and required rules
 * for a field against current record, user context, and workflow lock status.
 */
export function evaluateFieldCapability<TRecord extends Record<string, any>>(
  field: FieldConfig<any> | undefined,
  record: TRecord,
  user?: Record<string, unknown>,
  workflow?: WorkflowConfig<any>,
  systemField = false
): FieldCapabilityState {
  if (!field) {
    return {
      visible: true,
      disabled: false,
      readOnly: false,
      required: false,
    };
  }

  const ctx = { record, user };

  // 1. Evaluate visibility
  let visible = true;
  if (typeof field.visible === "function") {
    try {
      visible = Boolean(field.visible(ctx));
    } catch {
      visible = true;
    }
  } else if (typeof field.visible === "boolean") {
    visible = field.visible;
  }

  // 2. Computed fields or documents in locked workflow state are inherently read-only
  const isComputed = field.type === "computed";
  const isLocked = isRecordLocked(workflow, record);
  // Kernel-managed fields (tenant, timestamps, series, workflow status,
  // hidden/soft-delete stamps) are display-only in forms.
  const readOnly =
    isComputed || isLocked || systemField || field.type === "series" || Boolean(field.readOnly);

  // 3. Evaluate disabled rule (readOnly automatically disables direct input)
  let disabled = readOnly;
  if (!disabled) {
    if (typeof field.disabled === "function") {
      try {
        disabled = Boolean(field.disabled(ctx));
      } catch {
        disabled = false;
      }
    } else if (typeof field.disabled === "boolean") {
      disabled = field.disabled;
    }
  }

  // 4. Required flag
  const required = Boolean(field.required);

  return {
    visible,
    disabled,
    readOnly,
    required,
  };
}
