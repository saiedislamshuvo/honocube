export interface RevisionConflict<T = Record<string, unknown>> {
  id: string | number;
  expectedVersion?: string | number;
  currentVersion?: string | number;
  /**
   * @deprecated Not populated from server errors anymore (versions only);
   * refetch the record through the detail endpoint instead. Kept so
   * consumers may still construct conflicts manually for display.
   */
  serverRecord?: T;
  clientRecord?: T;
}

export type ConflictResolutionAction = "overwrite" | "reload" | "merge" | "cancel";
