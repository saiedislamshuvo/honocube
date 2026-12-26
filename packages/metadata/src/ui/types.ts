/**
 * Screen prop types for the metadata plugin UI. They live with the
 * screens (one package per plugin), not in headless @honocube/core
 * or in @honocube/app.
 */
import type { MetadataFieldDefinition } from "@honocube/core";

export interface MetadataManagerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  collectionName: string;
  metadata?: MetadataFieldDefinition[];
  onSaveField?: (field: MetadataFieldDefinition) => Promise<any> | void;
  onDeleteField?: (id: string) => Promise<any> | void;
  isLoading?: boolean;
}

export interface MetadataFormSectionProps {
  metadata: MetadataFieldDefinition[];
  values: Record<string, any>;
  onChange: (name: string, value: any) => void;
  errors?: Record<string, string>;
  disabled?: boolean;
  className?: string;
}
