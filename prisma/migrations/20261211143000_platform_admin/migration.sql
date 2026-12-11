-- Phase A: platform superadmin foundation.
-- User.isPlatformAdmin gates the /admin console (platform-level, across
-- all workspaces — separate from workspace roles). Defaults false for
-- every existing account; the first admin is granted out-of-band via
-- scripts/make-platform-admin.ts.
ALTER TABLE "User" ADD COLUMN "isPlatformAdmin" BOOLEAN NOT NULL DEFAULT false;

-- Platform-level audit trail for superadmin actions (not workspace-scoped,
-- unlike "AuditLog"). actorEmail is a snapshot so entries stay readable
-- after the actor account is deleted (actorId then goes NULL).
CREATE TABLE "PlatformAuditLog" (
    "id" TEXT NOT NULL,
    "actorId" TEXT,
    "actorEmail" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "targetType" TEXT,
    "targetId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlatformAuditLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PlatformAuditLog_createdAt_idx" ON "PlatformAuditLog"("createdAt");
CREATE INDEX "PlatformAuditLog_action_idx" ON "PlatformAuditLog"("action");

ALTER TABLE "PlatformAuditLog" ADD CONSTRAINT "PlatformAuditLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
