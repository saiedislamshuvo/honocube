/**
 * Screen prop types for the domains plugin UI. They live with the
 * screens (one package per plugin), not in headless @honocube/core
 * or in @honocube/app.
 */
import type { DomainMapping } from "@honocube/contracts";

export interface CustomDomainDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tenantId: string | number;
  existingDomain?: DomainMapping;
  onSave?: (domain: string, isPrimary?: boolean) => void | Promise<void>;
  onVerify?: (domainId: string) => void | Promise<void>;
  isSubmitting?: boolean;
  className?: string;
}

export interface DomainSettingsViewProps {
  tenantId: string | number;
  tenantName?: string;
  subdomain?: string;
  rootDomain?: string;
  domains?: DomainMapping[];
  onAddDomain?: (domain: string, isPrimary?: boolean) => void | Promise<void>;
  onVerifyDomain?: (domainId: string) => void | Promise<void>;
  onSetPrimary?: (domainId: string) => void | Promise<void>;
  onRemoveDomain?: (domainId: string) => void | Promise<void>;
  className?: string;
}
