import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import type { ServerListPageData } from "@/features/admin/use-server-list";
import { UsageManager, type AdminUsageRow } from "@/features/admin/usage-manager";
import { requirePlatformAdminPage } from "@/lib/platform-admin";
import { platformPlansService } from "@/services/platform-plans.service";

/**
 * Usage: per organization, current usage vs plan limits. Server
 * loads ONLY the first page (20); search/pagination fetch from
 * GET /api/admin/usage, usage computed for the page only.
 * Enforcement is automatic (HARD by default); over-limit rows are
 * highlighted for plan tuning.
 */
export default async function AdminUsagePage() {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();

  const initialPage = await platformPlansService.usageReportPage({ page: 1, pageSize: 20 });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Usage"
        description="Real usage against plan limits for every organization. Enforcement is automatic (HARD by default); over-limit rows are highlighted."
      />
      <UsageManager
        initialPage={
          JSON.parse(JSON.stringify(initialPage)) as ServerListPageData<AdminUsageRow>
        }
      />
    </div>
  );
}
