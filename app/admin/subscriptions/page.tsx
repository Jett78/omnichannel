import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { SubscriptionsTable } from "@/features/admin/subscriptions-manager";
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

  const [rows] = await Promise.all([platformPlansService.listSubscriptionSummaries()]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Subscriptions"
        description="One current subscription per organization. Click a row for full details and actions. New subscriptions enforce automatically (HARD): limits block and unpaid accounts lock after grace. SHADOW/SOFT remain per-organization admin overrides."
      />
      <SubscriptionsTable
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
          usageSummary: row.usageSummary,
          openInvoiceCount: row.openInvoiceCount,
          openInvoiceTotal: row.openInvoiceTotal,
          overrides: row.overrides.map((override) => ({
            id: override.id,
            workspaceId: override.workspaceId,
            key: override.key,
            value: override.value as number | boolean | null,
            reason: override.reason,
            expiresAtLabel: dateLabel(override.expiresAt),
          })),
        }))}
      />
    </div>
  );
}
