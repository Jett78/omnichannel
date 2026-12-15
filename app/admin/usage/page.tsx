import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { UsageManager } from "@/features/admin/usage-manager";
import { requirePlatformAdminPage } from "@/lib/platform-admin";

/**
 * Usage: per organization, current usage vs plan limits. Data loads
 * client-side via React Query (GET /api/admin/usage,
 * server-paginated, usage computed for the page only); the sidebar
 * prefetches page 1 on hover. Enforcement is automatic (HARD by
 * default); over-limit rows are highlighted for plan tuning.
 */
export default async function AdminUsagePage() {
  await connection();
  // Guard before any render — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Usage"
        description="Real usage against plan limits for every organization. Enforcement is automatic (HARD by default); over-limit rows are highlighted."
      />
      <UsageManager />
    </div>
  );
}
