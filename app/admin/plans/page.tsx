import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { PlansManager } from "@/features/admin/plans-manager";
import { requirePlatformAdminPage } from "@/lib/platform-admin";

/**
 * Plans (Phase C): versioned pricing + entitlement definitions.
 * Guard + header only — the manager fetches client-side via React
 * Query (GET /api/admin/plans).
 */
export default async function AdminPlansPage() {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();

  return (
    <div className="flex flex-col gap-5">
      <PageHeader variant="admin"
        title="Plans"
        description="Prices, limits, and features for each plan. Edits apply to current subscribers immediately."
      />
      <PlansManager />
    </div>
  );
}
