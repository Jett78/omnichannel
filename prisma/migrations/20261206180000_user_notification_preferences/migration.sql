-- Per-user notification preferences (Settings → Notification preferences),
-- stored as JSON on the User row; NULL means "all defaults" (see
-- lib/notification-preferences.ts).
ALTER TABLE "User" ADD COLUMN "notificationPreferences" JSONB;
