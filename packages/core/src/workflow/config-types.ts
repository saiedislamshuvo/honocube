export type WorkflowVariant =
  | "default"
  | "secondary"
  | "destructive"
  | "outline"
  | "success";

export interface WorkflowState {
  name: string;
  label?: string;
  color?: string;
  variant?: WorkflowVariant;
  /** Backend state rule: whether regular field edits are allowed. */
  editable?: boolean;
  allowFields?: string[];
  roles?: string[];
}

export interface WorkflowTransition<TRecord = Record<string, unknown>> {
  from: string | string[];
  to: string;
  label?: string;
  variant?: WorkflowVariant;
  /** Legacy frontend-only role gate. Prefer `roles` (backend shape). */
  role?: string | string[];
  /** Backend shape: roles allowed to execute this action. */
  roles?: string[];
  /** Backend shape: permission name evaluated server-side. */
  permission?: string;
  /** Backend shape: execution requires a non-empty reason. */
  requireReason?: boolean;
  canExecute?: (ctx: { record: TRecord; user?: Record<string, unknown> }) => boolean;
}

/**
 * Frontend workflow config. This is a separate frontend declaration: it may
 * be copied from a backend resource definition (the `actions` / record
 * `states` / `editableStates` shape) and then customized with labels and
 * variants, or written in the legacy frontend shape (`transitions` /
 * array `states` / `locked`). Both shapes normalize to the same engine.
 * The server remains authoritative: detail responses carry
 * `allowedActions`, and execution always goes through
 * `POST /:id/transition`, never a PATCH of the status field.
 */
export interface WorkflowConfig<TRecord = Record<string, unknown>> {
  /** Status column. Defaults to "status" (backend default). */
  field?: string;
  initial?: string;
  /** Backend shape: per-state edit rules. Legacy shape: state list. */
  states?: Array<string | WorkflowState> | Record<string, Omit<WorkflowState, "name">>;
  /** Backend shape: states where regular edits are allowed. */
  editableStates?: string[];
  /** Legacy frontend shape: states where editing is frozen. */
  locked?: string[];
  /** Backend shape (preferred): named actions sent to the transition endpoint. */
  actions?: Record<string, WorkflowTransition<TRecord>>;
  /** Legacy frontend shape, or backend array shape with optional `action`. */
  transitions?:
    | Record<string, WorkflowTransition<TRecord>>
    | Array<WorkflowTransition<TRecord> & { action?: string }>;
}
