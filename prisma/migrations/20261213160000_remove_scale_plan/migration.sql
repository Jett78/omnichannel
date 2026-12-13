-- Remove the Scale launch plan (Jeet, 2026-12-13: keep 3 public
-- packages — Starter, Pro, Growth; Internal stays as the hidden
-- system plan). Scale was also removed from lib/plans/launch-plans.ts
-- so fresh seeds never create it; this migration handles databases
-- where the plans migration (20261211153000) already inserted it.
--
-- Branch logic, safe on Neon and fresh VPS databases alike:
--   * No Subscription / Invoice / BillingRequest references Scale
--     (including pendingPlanId / targetPlanId / requestedPlanId)
--     → DELETE the plan row. PlanPrice and PlanEntitlement rows
--     cascade (onDelete: Cascade in schema).
--   * Any reference exists → ARCHIVE instead (status ARCHIVED,
--     isPublic false) so subscription/billing history survives;
--     archived plans cannot be assigned or chosen for upgrades,
--     and existing subscribers keep resolving entitlements.
-- Runs once per database; an admin unarchiving Scale afterwards
-- (archive branch) will not be re-archived by seed or migrations.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "Plan" WHERE "id" = 'plan_scale_v1') THEN
    IF EXISTS (
         SELECT 1 FROM "Subscription"
         WHERE "planId" = 'plan_scale_v1' OR "pendingPlanId" = 'plan_scale_v1'
       )
       OR EXISTS (SELECT 1 FROM "Invoice" WHERE "targetPlanId" = 'plan_scale_v1')
       OR EXISTS (SELECT 1 FROM "BillingRequest" WHERE "requestedPlanId" = 'plan_scale_v1')
    THEN
      UPDATE "Plan"
      SET "status" = 'ARCHIVED', "isPublic" = false, "updatedAt" = now()
      WHERE "id" = 'plan_scale_v1';
    ELSE
      DELETE FROM "Plan" WHERE "id" = 'plan_scale_v1';
    END IF;
  END IF;
END $$;

-- Also remove duplicate DRAFT plans (Jeet, 2026-12-13: "yes rem
-- them too") — admin-created drafts named exactly like a launch
-- plan (Starter/Pro/Growth/Scale/Internal) that are not the launch
-- row itself. Narrow predicate: DRAFT status + launch name +
-- non-launch id + zero subscription/invoice/billing-request
-- references. Referenced duplicates and uniquely-named drafts
-- Jeet creates later are left untouched. Prices/entitlements
-- cascade.
DELETE FROM "Plan" p
WHERE p."status" = 'DRAFT'
  AND p."name" IN ('Starter', 'Pro', 'Growth', 'Scale', 'Internal')
  AND p."id" NOT IN (
    'plan_starter_v1', 'plan_pro_v1', 'plan_growth_v1',
    'plan_scale_v1', 'plan_internal_v1'
  )
  AND NOT EXISTS (
    SELECT 1 FROM "Subscription" s
    WHERE s."planId" = p."id" OR s."pendingPlanId" = p."id"
  )
  AND NOT EXISTS (SELECT 1 FROM "Invoice" i WHERE i."targetPlanId" = p."id")
  AND NOT EXISTS (
    SELECT 1 FROM "BillingRequest" b WHERE b."requestedPlanId" = p."id"
  );
