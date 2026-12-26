/**
 * Screen prop types for the notifications plugin UI. They live with the
 * screens (one package per plugin), not in headless @honocube/core
 * or in @honocube/app.
 */
import type { InAppNotification, NotificationRule } from "@honocube/contracts";

export interface NotificationBellProps {
  notifications?: InAppNotification[];
  unreadCount?: number;
  onMarkAsRead?: (id: string) => void;
  onMarkAllAsRead?: () => void;
  onNotificationClick?: (notification: InAppNotification) => void;
  className?: string;
}

export interface NotificationRuleDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  rule?: Partial<NotificationRule>;
  availableResources?: string[];
  onSaveRule?: (rule: NotificationRule) => void | Promise<void>;
  isSaving?: boolean;
}
