-- BYOK on Starter (Jeet, 2026-12-13): enable ai.byok.enabled for
-- the launch Starter plan so current Starter subscribers can save
-- their own AI key without a manual plan edit. Launch data in
-- lib/plans/launch-plans.ts matches for fresh installs.
-- Admin-created Starter-named plans are untouched.
UPDATE "PlanEntitlement"
SET "value" = 'true'::jsonb
WHERE "planId" = 'plan_starter_v1' AND "key" = 'ai.byok.enabled';
