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
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Plans"
        description="Edit plans in place — limit changes apply to subscribers immediately, price changes from their next invoice. Delete archives plans with history."
      />
      <PlansManager />
    </div>
  );
}
