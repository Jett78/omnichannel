import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { WorkspacesManager } from "@/features/admin/workspaces-manager";
import { requirePlatformAdminPage } from "@/lib/platform-admin";

/**
 * Workspaces (Phase B): customer workspaces grouped under their
 * organization. Data loads client-side via React Query
 * (GET /api/admin/workspaces, server-paginated); the sidebar
 * prefetches page 1 on hover.
 */
export default async function AdminWorkspacesPage() {
  await connection();
  // Guard before any render — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();

  return (
    <div className="flex min-w-0 flex-col gap-5 sm:gap-6">
      <PageHeader variant="admin"
        title="Workspaces"
        description="Every workspace across all organizations. Edit, suspend or resume a workspace here; create new ones from the Organizations page."
      />
      <WorkspacesManager />
    </div>
  );
}
