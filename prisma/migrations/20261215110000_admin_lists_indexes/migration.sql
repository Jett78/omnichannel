-- Admin list scaling (2026-12-15): server-paginated Organizations /
-- Workspaces / Subscriptions / Usage lists filter and sort by these
-- columns. Organization had no index at all (deletedAt scope +
-- createdAt sort); Workspace sort is organization name then
-- createdAt; Subscription status filter joins on (status,
-- organizationId). Existing indexes kept: Workspace(organizationId),
-- Subscription(organizationId, status), Subscription(planId).
CREATE INDEX IF NOT EXISTS "Organization_deletedAt_createdAt_idx"
  ON "Organization" ("deletedAt", "createdAt");
CREATE INDEX IF NOT EXISTS "Workspace_createdAt_idx"
  ON "Workspace" ("createdAt");
CREATE INDEX IF NOT EXISTS "Subscription_status_organizationId_idx"
  ON "Subscription" ("status", "organizationId");
