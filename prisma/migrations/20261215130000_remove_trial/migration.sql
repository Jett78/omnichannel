-- Remove the trial feature (Jeet, 2026-12-15): no new trials, plan
-- trial-days and subscription trial-end columns dropped.
-- Existing TRIALING subscriptions convert to ACTIVE, keeping their
-- trial end as the period end (fallback: existing period end, then
-- now + billing interval). The TRIALING enum value stays — removing
-- a Postgres enum value requires recreating the type; no code path
-- creates it after this migration.
UPDATE "Subscription"
SET "status" = 'ACTIVE',
    "currentPeriodEnd" = COALESCE(
      "trialEndsAt",
      "currentPeriodEnd",
      CURRENT_TIMESTAMP + CASE WHEN "billingInterval" = 'MONTH'
        THEN INTERVAL '30 days' ELSE INTERVAL '365 days' END
    ),
    "statusChangedAt" = CURRENT_TIMESTAMP
WHERE "status" = 'TRIALING';

ALTER TABLE "Plan" DROP COLUMN "trialDays";
ALTER TABLE "Subscription" DROP COLUMN "trialEndsAt";
