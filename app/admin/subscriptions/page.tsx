import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { SubscriptionsTable } from "@/features/admin/subscriptions-manager";
import { requirePlatformAdminPage } from "@/lib/platform-admin";

/**
 * Subscriptions: one current subscription per organization. Data
 * loads client-side via React Query (GET /api/admin/subscriptions,
 * server-paginated); the sidebar prefetches page 1 on hover.
 */
export default async function AdminSubscriptionsPage() {
  await connection();
  // Guard before any render — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Subscriptions"
        description="One current subscription per organization. Click a row for full details and actions. New subscriptions enforce automatically (HARD): limits block and unpaid accounts lock after grace. SHADOW/SOFT remain per-organization admin overrides."
      />
      <SubscriptionsTable />
    </div>
  );
}
