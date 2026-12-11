import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { SubscriptionsManager } from "@/features/admin/subscriptions-manager";
import { requirePlatformAdminPage } from "@/lib/platform-admin";
import { platformPlansService } from "@/services/platform-plans.service";

function dateLabel(date: Date | null): string | null {
  return date
    ? date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })
    : null;
}

/** Subscriptions (Phase C, shadow): assign plans, add-ons, overrides. */
export default async function AdminSubscriptionsPage() {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();

  const [rows, plans] = await Promise.all([
    platformPlansService.listSubscriptions(),
    platformPlansService.listPlans(),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Subscriptions"
        description="One current subscription per organization. SHADOW reports only; SOFT blocks at plan limits; HARD also restricts read-only/suspended accounts."
      />
      <SubscriptionsManager
        rows={rows.map((row) => ({
          organization: row.organization,
          subscription: row.subscription
            ? {
                id: row.subscription.id,
                plan: row.subscription.plan,
                status: row.subscription.status,
                billingInterval: row.subscription.billingInterval,
                enforcementMode: row.subscription.enforcementMode,
                currentPeriodEndLabel: dateLabel(row.subscription.currentPeriodEnd),
                trialEndsAtLabel: dateLabel(row.subscription.trialEndsAt),
                pendingPlanId: row.subscription.pendingPlanId,
                pendingInterval: row.subscription.pendingInterval,
                addons: row.subscription.addons,
              }
            : null,
          overrides: row.overrides.map((override) => ({
            id: override.id,
            workspaceId: override.workspaceId,
            key: override.key,
            value: override.value as number | boolean | null,
            reason: override.reason,
            expiresAtLabel: dateLabel(override.expiresAt),
          })),
        }))}
        publishedPlans={plans
          .filter((plan) => plan.status === "PUBLISHED")
          .map((plan) => ({
            id: plan.id,
            code: plan.code,
            version: plan.version,
            name: plan.name,
            trialDays: plan.trialDays,
            prices: plan.prices.map((price) => ({
              interval: price.interval,
              amount: price.amount,
            })),
          }))}
      />
    </div>
  );
}
