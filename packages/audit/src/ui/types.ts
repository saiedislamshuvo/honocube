/**
 * Screen prop types for the audit plugin UI. They live with the
 * screens (one package per plugin), not in headless @honocube/core
 * or in @honocube/app.
 */
import type { Collection } from "@honocube/core";
import type { AuditEntry } from "@honocube/contracts";

export interface AuditTrailViewProps {
  entries?: AuditEntry[];
  /** Collection to fetch the trail for when `entries` is not supplied. */
  collection?: Collection<any>;
  resource?: string;
  recordId?: string | number;
  onClearAudit?: () => void;
  isLoading?: boolean;
  className?: string;
}
