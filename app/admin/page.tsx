import { connection } from "next/server";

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
    <div className="flex min-w-0 flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight">Overview</h1>
          <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
            Platform-wide totals and analytics across every customer workspace.
          </p>
        </div>
      </header>
      <OverviewManager />
    </div>
  );
}
