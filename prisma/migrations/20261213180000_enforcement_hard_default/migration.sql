-- Automatic enforcement (Jeet, 2026-12-13): new subscriptions default
-- to HARD like competitors — plan limits block, and unpaid accounts
-- lock through the lifecycle sweep after grace. SHADOW/SOFT remain
-- per-organization admin overrides set after assignment.
ALTER TABLE "Subscription" ALTER COLUMN "enforcementMode" SET DEFAULT 'HARD';

-- Flip existing current subscriptions on public plans (Starter/Pro/
-- Growth and any admin-created public plan) from SHADOW/SOFT to HARD.
-- Internal (non-public) subscriptions and CANCELLED history rows are
-- untouched.
UPDATE "Subscription" AS s
SET "enforcementMode" = 'HARD'
FROM "Plan" AS p
WHERE s."planId" = p."id"
  AND p."isPublic" = true
  AND s."status" <> 'CANCELLED'
  AND s."enforcementMode" <> 'HARD';
