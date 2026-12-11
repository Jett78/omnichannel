-- Phase D: AI usage metering columns + subscription lifecycle stamps.
-- Metering columns are nullable: rows written before Phase D keep
-- null provider/model/tokens (unknown, never backfilled with guesses).
ALTER TABLE "AiUsageLog" ADD COLUMN "provider" TEXT;
ALTER TABLE "AiUsageLog" ADD COLUMN "model" TEXT;
ALTER TABLE "AiUsageLog" ADD COLUMN "inputTokens" INTEGER;
ALTER TABLE "AiUsageLog" ADD COLUMN "outputTokens" INTEGER;
ALTER TABLE "AiUsageLog" ADD COLUMN "estimatedCostUsd" DOUBLE PRECISION;

-- Lifecycle: statusChangedAt drives READ_ONLY -> SUSPENDED timing;
-- graceEndsAt is set when a subscription enters PAST_DUE.
ALTER TABLE "Subscription" ADD COLUMN "statusChangedAt" TIMESTAMP(3);
UPDATE "Subscription" SET "statusChangedAt" = "updatedAt";
ALTER TABLE "Subscription" ALTER COLUMN "statusChangedAt" SET NOT NULL;
ALTER TABLE "Subscription" ALTER COLUMN "statusChangedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Subscription" ADD COLUMN "graceEndsAt" TIMESTAMP(3);
