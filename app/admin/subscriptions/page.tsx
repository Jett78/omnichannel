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
    <div className="flex flex-col gap-5">
      <PageHeader variant="admin"
        title="Subscriptions"
        description="One subscription per organization. Open a row to change its plan, status, expiry, or overrides."
      />
      <SubscriptionsTable />
    </div>
  );
}
