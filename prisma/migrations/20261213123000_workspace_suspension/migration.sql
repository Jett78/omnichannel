-- Workspace suspension (superadmin, per workspace from
-- /admin/organizations). The row and everything under it
-- (conversations, channels, members) are kept; suspendedAt cuts
-- member access and channel processing until the workspace is
-- resumed — the workspace-scoped twin of organization soft delete.
-- suspendedByEmail/suspensionReason snapshot the acting admin and
-- optional note for the admin lists.
ALTER TABLE "Workspace" ADD COLUMN "suspendedAt" TIMESTAMP(3);
ALTER TABLE "Workspace" ADD COLUMN "suspendedByEmail" TEXT;
ALTER TABLE "Workspace" ADD COLUMN "suspensionReason" TEXT;
