import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { OverviewManager } from "@/features/admin/overview-manager";
import { requirePlatformAdminPage } from "@/lib/platform-admin";

/**
 * Superadmin overview. Guard + header render on the server; the
 * counts/analytics load client-side via React Query
 * (GET /api/admin/overview) so revisits render from cache.
 */
export default async function AdminOverviewPage() {
  await connection();
  // Guard again here, before any query: with streaming, the layout
  // guard alone does not stop this page rendering into the payload.
  await requirePlatformAdminPage();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Overview"
        description="Platform-wide totals and analytics across every customer workspace."
      />
      <OverviewManager />
    </div>
  );
}
