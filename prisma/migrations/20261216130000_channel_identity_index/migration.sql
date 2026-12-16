-- Duplicate-channel guard + webhook resolution look channels up by
-- provider + externalAccountId across workspaces. Plain index only:
-- a unique index would fail on databases that already hold legacy
-- duplicate connections (the state the guard exists to clean up).
CREATE INDEX "Channel_provider_externalAccountId_idx" ON "Channel"("provider", "externalAccountId");
