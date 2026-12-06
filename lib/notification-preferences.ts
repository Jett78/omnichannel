/**
 * Per-user notification preferences (Settings → Notification preferences),
 * stored as JSON on the User row. Every key defaults to true so a user who
 * never touches Settings keeps receiving exactly what the app sends today;
 * turning a key off suppresses that category at creation time.
 */
export interface NotificationPreferences {
  /** "You were assigned a conversation" notifications. */
  assigned: boolean;
  /** "@mention in an internal note" notifications. */
  mentioned: boolean;
  /** New conversations / messages in conversations nobody is assigned to yet. */
  unassigned: boolean;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  assigned: true,
  mentioned: true,
  unassigned: true,
};

export function parseNotificationPreferences(raw: unknown): NotificationPreferences {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_NOTIFICATION_PREFERENCES };
  const value = raw as Record<string, unknown>;
  const pick = (key: keyof NotificationPreferences): boolean =>
    typeof value[key] === "boolean" ? value[key] : DEFAULT_NOTIFICATION_PREFERENCES[key];
  return {
    assigned: pick("assigned"),
    mentioned: pick("mentioned"),
    unassigned: pick("unassigned"),
  };
}
