-- Admin scale indexes (2026-12-15, workstream D): every admin
-- list/picker/detail/overview filter, sort and search column gets a
-- matching index so the console stays fast at millions of rows.
-- Substring ILIKE search cannot use a btree, so searched text
-- columns get pg_trgm GIN indexes (declared in schema.prisma via
-- postgresqlExtensions). Composite indexes carry the id tiebreaker
-- the list ORDER BYs use. Plain CREATE INDEX (Prisma migrations run
-- in a transaction, so no CONCURRENTLY): brief write lock per index,
-- acceptable at current table sizes — revisit before applying to a
-- multi-million-row production table.
-- CreateExtension
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- DropIndex
DROP INDEX IF EXISTS "User_isPlatformAdmin_createdAt_idx";

-- DropIndex
DROP INDEX IF EXISTS "Account_userId_idx";

-- DropIndex
DROP INDEX IF EXISTS "Organization_deletedAt_createdAt_idx";

-- DropIndex
DROP INDEX IF EXISTS "Workspace_organizationId_idx";

-- DropIndex
DROP INDEX IF EXISTS "Workspace_createdAt_idx";

-- DropIndex
DROP INDEX IF EXISTS "WorkspaceMember_userId_idx";

-- DropIndex
DROP INDEX IF EXISTS "PlatformAuditLog_action_idx";

-- DropIndex
DROP INDEX IF EXISTS "Subscription_organizationId_status_idx";

-- DropIndex
DROP INDEX IF EXISTS "Subscription_planId_idx";

-- DropIndex
DROP INDEX IF EXISTS "EntitlementOverride_organizationId_key_idx";

-- CreateIndex
CREATE INDEX IF NOT EXISTS "User_isPlatformAdmin_createdAt_id_idx" ON "User"("isPlatformAdmin", "createdAt", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "User_createdAt_id_idx" ON "User"("createdAt", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "User_name_idx" ON "User" USING GIN ("name" gin_trgm_ops);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "User_email_idx" ON "User" USING GIN ("email" gin_trgm_ops);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Account_userId_providerId_idx" ON "Account"("userId", "providerId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Organization_deletedAt_createdAt_id_idx" ON "Organization"("deletedAt", "createdAt", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Organization_deletedAt_name_id_idx" ON "Organization"("deletedAt", "name", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Organization_name_idx" ON "Organization" USING GIN ("name" gin_trgm_ops);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Organization_slug_idx" ON "Organization" USING GIN ("slug" gin_trgm_ops);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Workspace_organizationId_createdAt_id_idx" ON "Workspace"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Workspace_createdAt_id_idx" ON "Workspace"("createdAt", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Workspace_name_id_idx" ON "Workspace"("name", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Workspace_suspendedAt_createdAt_id_idx" ON "Workspace"("suspendedAt", "createdAt", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Workspace_name_idx" ON "Workspace" USING GIN ("name" gin_trgm_ops);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Workspace_slug_idx" ON "Workspace" USING GIN ("slug" gin_trgm_ops);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "WorkspaceMember_userId_role_idx" ON "WorkspaceMember"("userId", "role");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Invitation_status_expiresAt_workspaceId_idx" ON "Invitation"("status", "expiresAt", "workspaceId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Channel_status_workspaceId_idx" ON "Channel"("status", "workspaceId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Conversation_createdAt_channelId_idx" ON "Conversation"("createdAt", "channelId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Conversation_status_workspaceId_idx" ON "Conversation"("status", "workspaceId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Message_createdAt_type_direction_conversationId_idx" ON "Message"("createdAt", "type", "direction", "conversationId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PlatformAuditLog_action_createdAt_id_idx" ON "PlatformAuditLog"("action", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PlatformAuditLog_actorEmail_idx" ON "PlatformAuditLog" USING GIN ("actorEmail" gin_trgm_ops);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PlatformAuditLog_action_idx" ON "PlatformAuditLog" USING GIN ("action" gin_trgm_ops);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PlatformAuditLog_targetType_idx" ON "PlatformAuditLog" USING GIN ("targetType" gin_trgm_ops);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PlatformAuditLog_targetId_idx" ON "PlatformAuditLog" USING GIN ("targetId" gin_trgm_ops);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AiUsageLog_createdAt_idx" ON "AiUsageLog"("createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Plan_name_idx" ON "Plan"("name");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Subscription_organizationId_status_createdAt_id_idx" ON "Subscription"("organizationId", "status", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Subscription_planId_status_organizationId_idx" ON "Subscription"("planId", "status", "organizationId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EntitlementOverride_organizationId_workspaceId_startsAt_exp_idx" ON "EntitlementOverride"("organizationId", "workspaceId", "startsAt", "expiresAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EntitlementOverride_organizationId_createdAt_id_idx" ON "EntitlementOverride"("organizationId", "createdAt" DESC, "id" DESC);


-- Audit metadata text search: expression trigram index. Prisma
-- cannot declare expression indexes in schema.prisma, so this one
-- lives only in the migration (documented in the schema comment).
CREATE INDEX IF NOT EXISTS "PlatformAuditLog_metadata_text_trgm_idx"
  ON "PlatformAuditLog" USING GIN (("metadata"::text) gin_trgm_ops);
