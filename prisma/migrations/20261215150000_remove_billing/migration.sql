-- Remove billing completely (Jeet, 2026-12-15): plans are assigned
-- manually and expiry is extended by hand; future auto-billing will
-- be rebuilt. Invoice/payment/upgrade-request history is discarded.
-- Scheduled-downgrade / cancel-at-period-end fields were billing-only.
DROP TABLE IF EXISTS "BillingRequest";
DROP TABLE IF EXISTS "Payment";
DROP TABLE IF EXISTS "InvoiceLineItem";
DROP TABLE IF EXISTS "Invoice";
DROP TYPE IF EXISTS "BillingRequestStatus";
DROP TYPE IF EXISTS "PaymentStatus";
DROP TYPE IF EXISTS "PaymentMethod";
DROP TYPE IF EXISTS "InvoiceStatus";
ALTER TABLE "Subscription" DROP COLUMN IF EXISTS "pendingPlanId";
ALTER TABLE "Subscription" DROP COLUMN IF EXISTS "pendingInterval";
ALTER TABLE "Subscription" DROP COLUMN IF EXISTS "cancelAtPeriodEnd";
