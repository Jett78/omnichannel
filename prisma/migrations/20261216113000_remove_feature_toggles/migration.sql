-- Remove three plan feature toggles (Jeet, 2026-12-16):
-- data.export.enabled and analytics.advanced were never wired to a
-- real feature; whatsapp.templates.enabled is unwanted — WhatsApp
-- template management is now available on every plan (ungated in
-- code). The keys are gone from the entitlement registry, so delete
-- their stored values: plan entitlements and per-customer overrides.
DELETE FROM "PlanEntitlement"
WHERE "key" IN (
  'data.export.enabled',
  'analytics.advanced',
  'whatsapp.templates.enabled'
);

DELETE FROM "EntitlementOverride"
WHERE "key" IN (
  'data.export.enabled',
  'analytics.advanced',
  'whatsapp.templates.enabled'
);
