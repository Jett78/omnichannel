import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { PlansManager } from "@/features/admin/plans-manager";
import { requirePlatformAdminPage } from "@/lib/platform-admin";
import { platformPlansService } from "@/services/platform-plans.service";

/** Plans (Phase C): versioned pricing + entitlement definitions. */
export default async function AdminPlansPage() {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();

  const plans = await platformPlansService.listPlans();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Plans"
        description="Edit plans in place — limit changes apply to subscribers immediately, price changes from their next invoice. Delete archives plans with history."
      />
      <PlansManager
        plans={plans.map((plan) => ({
          ...plan,
          entitlements: plan.entitlements as Record<string, number | boolean | null>,
        }))}
      />
    </div>
  );
}
