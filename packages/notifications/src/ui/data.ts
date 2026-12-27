/**
 * Data layer for the notifications plugin screens, wired to the plugin's real
 * HTTP routes. Screens stay controlled (props in, callbacks out); pass
 * these functions as the callbacks, e.g.
 * `onSaveRule={client.saveRule}`. The host owns auth/tenant headers via
 * the shared ApiClient from @honocube/core.
 */
import type { ApiClient } from "@honocube/core";

import type { InAppNotification, NotificationRule } from "@honocube/core";

export function createNotificationsClient(client: ApiClient) {
  return {
    /** GET /notifications — feeds NotificationBell `notifications`/`unreadCount`. */
    async listNotifications(filter: { read?: boolean; limit?: number } = {}): Promise<{ notifications: InAppNotification[]; unreadCount: number }> {
      const res = await client.get<InAppNotification[]>("/notifications", {
        ...(filter.read !== undefined ? { read: String(filter.read) } : {}),
        ...(filter.limit !== undefined ? { limit: filter.limit } : {}),
      });
      const unreadCount = (res as { unreadCount?: number }).unreadCount ?? (res.data ?? []).filter((n) => !n.read).length;
      return { notifications: res.data ?? [], unreadCount };
    },
    /** POST /notifications/:id/read — own inbox only; matches NotificationBell `onMarkAsRead`. */
    async markAsRead(id: string): Promise<void> {
      await client.post(`/notifications/${encodeURIComponent(id)}/read`, {});
    },
    /** POST /notifications/mark-all-read — own inbox only; matches NotificationBell `onMarkAllAsRead`. */
    async markAllAsRead(): Promise<void> {
      await client.post("/notifications/mark-all-read", {});
    },
    /** DELETE /notifications/:id */
    async deleteNotification(id: string): Promise<void> {
      await client.delete(`/notifications/${encodeURIComponent(id)}`);
    },
    /** GET /notification-rules */
    async listRules(resource?: string): Promise<NotificationRule[]> {
      const res = await client.get<NotificationRule[]>("/notification-rules", resource ? { resource } : undefined);
      return res.data ?? [];
    },
    /** POST /notification-rules (new) or PUT /notification-rules/:id (existing) — matches NotificationRuleDialog `onSaveRule` when bound with the known ids. */
    async saveRule(rule: NotificationRule, existingIds?: ReadonlySet<string>): Promise<NotificationRule> {
      if (rule.id && existingIds?.has(rule.id)) {
        const res = await client.put<NotificationRule>(`/notification-rules/${encodeURIComponent(rule.id)}`, rule);
        return res.data;
      }
      const res = await client.post<NotificationRule>("/notification-rules", rule);
      return res.data;
    },
    /** DELETE /notification-rules/:id */
    async deleteRule(id: string): Promise<void> {
      await client.delete(`/notification-rules/${encodeURIComponent(id)}`);
    },
  };
}
export type NotificationsClient = ReturnType<typeof createNotificationsClient>;
