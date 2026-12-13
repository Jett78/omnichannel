-- Conversations/month limit + Growth perks (Jeet, 2026-12-13).
-- New entitlement keys: conversations.monthly.max (Starter 500,
-- Pro 2,500, Growth/Internal unlimited), support.priority.enabled
-- support.24x7.enabled (all plans on) and
-- onboarding.program.enabled (Growth + Internal on).
-- Insert rows for every existing plan that lacks them so current
-- subscribers get the values without a manual plan edit.
-- Admin-created plans get unlimited conversations and perks off
-- (registry defaults); the superadmin can edit them afterwards.
INSERT INTO "PlanEntitlement" ("id", "planId", "key", "value")
SELECT
  'ent_' || md5(p."id" || ':conversations.monthly.max'),
  p."id",
  'conversations.monthly.max',
  CASE p."id"
    WHEN 'plan_starter_v1' THEN '500'::jsonb
    WHEN 'plan_pro_v1' THEN '2500'::jsonb
    ELSE 'null'::jsonb
  END
FROM "Plan" p
ON CONFLICT ("planId", "key") DO NOTHING;

INSERT INTO "PlanEntitlement" ("id", "planId", "key", "value")
SELECT
  'ent_' || md5(p."id" || ':' || k."key"),
  p."id",
  k."key",
  CASE
    WHEN k."key" = 'support.24x7.enabled' THEN 'true'::jsonb
    WHEN p."id" IN ('plan_growth_v1', 'plan_internal_v1') THEN 'true'::jsonb
    ELSE 'false'::jsonb
  END
FROM "Plan" p
CROSS JOIN (VALUES
  ('support.priority.enabled'),
  ('support.24x7.enabled'),
  ('onboarding.program.enabled')
) AS k("key")
ON CONFLICT ("planId", "key") DO NOTHING;
