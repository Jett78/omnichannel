-- Phase B: organizations (provisioning unit above Workspace).
-- The platform superadmin creates an Organization per customer and
-- workspaces under it; subscriptions attach here in Phase C.

CREATE TABLE "Organization" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Organization_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Organization_slug_key" ON "Organization"("slug");

ALTER TABLE "Workspace" ADD COLUMN "organizationId" TEXT;

-- Backfill: one organization per existing workspace, reusing the
-- workspace name/slug (workspace slugs are unique, so organization
-- slugs stay unique too). The org id derives from the workspace id,
-- which keeps this a single set-based pass with no client round-trips.
INSERT INTO "Organization" ("id", "name", "slug", "createdAt", "updatedAt")
SELECT 'org_' || "id", "name", "slug", "createdAt", "updatedAt" FROM "Workspace";

UPDATE "Workspace" SET "organizationId" = 'org_' || "id";

ALTER TABLE "Workspace" ALTER COLUMN "organizationId" SET NOT NULL;

CREATE INDEX "Workspace_organizationId_idx" ON "Workspace"("organizationId");

-- RESTRICT, not CASCADE: deleting an organization must never silently
-- delete its workspaces (and every conversation inside them).
ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
