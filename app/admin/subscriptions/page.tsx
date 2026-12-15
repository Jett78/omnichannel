import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import {
  SubscriptionsTable,
  toSubscriptionSummaryRow,
  type AdminSubscriptionSummaryApiRow,
} from "@/features/admin/subscriptions-manager";
import { requirePlatformAdminPage } from "@/lib/platform-admin";
import { platformPlansService } from "@/services/platform-plans.service";

/**
 * Subscriptions: one current subscription per organization. Server
 * loads ONLY the first page (20); search/status filter/pagination
 * fetch from GET /api/admin/subscriptions.
 */
export default async function AdminSubscriptionsPage() {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();

  const initialPage =
    await platformPlansService.listSubscriptionSummariesPage({ page: 1, pageSize: 20 });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Subscriptions"
        description="One current subscription per organization. Click a row for full details and actions. New subscriptions enforce automatically (HARD): limits block and unpaid accounts lock after grace. SHADOW/SOFT remain per-organization admin overrides."
      />
      <SubscriptionsTable
        initialPage={{
          ...initialPage,
          items: initialPage.items.map((row) =>
            toSubscriptionSummaryRow(row as unknown as AdminSubscriptionSummaryApiRow),
          ),
        }}
      />
    </div>
  );
}
