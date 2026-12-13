-- Admin Users server pagination: non-admin list/count in createdAt
-- order, and role filter (EXISTS membership with role).
CREATE INDEX "User_isPlatformAdmin_createdAt_idx" ON "User"("isPlatformAdmin", "createdAt");
CREATE INDEX "WorkspaceMember_role_userId_idx" ON "WorkspaceMember"("role", "userId");
