-- Organization soft delete (superadmin, password-confirmed from
-- /admin/organizations). The row and everything under it (workspaces,
-- conversations, billing history) are kept; deletedAt cuts member
-- access and channel processing until the organization is restored.
-- deletedByEmail snapshots the acting admin for the deleted list.
ALTER TABLE "Organization" ADD COLUMN "deletedAt" TIMESTAMP(3);
ALTER TABLE "Organization" ADD COLUMN "deletedByEmail" TEXT;
