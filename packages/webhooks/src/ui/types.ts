/**
 * Screen prop types for the webhooks plugin UI. They live with the
 * screens (one package per plugin), not in headless @honocube/core
 * or in @honocube/app.
 */
import type { WebhookEndpoint, WebhookDeliveryRecord } from "@honocube/contracts";

export interface WebhookManagerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  endpoint?: Partial<WebhookEndpoint>;
  availableResources?: string[];
  onSaveEndpoint?: (endpoint: WebhookEndpoint) => void | Promise<void>;
  onTestEndpoint?: (endpoint: Partial<WebhookEndpoint>) => Promise<WebhookDeliveryRecord>;
  isSaving?: boolean;
}

export interface WebhookDeliveriesViewProps {
  deliveries?: WebhookDeliveryRecord[];
  endpoints?: WebhookEndpoint[];
  onRetryDelivery?: (deliveryId: string) => void | Promise<void>;
  onClearDeliveries?: () => void | Promise<void>;
  isLoading?: boolean;
  className?: string;
}
