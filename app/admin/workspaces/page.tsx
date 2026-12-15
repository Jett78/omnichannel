import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import type { ServerListPageData } from "@/features/admin/use-server-list";
import {
  WorkspacesManager,
  type AdminWorkspaceListRow,
} from "@/features/admin/workspaces-manager";
import { requirePlatformAdminPage } from "@/lib/platform-admin";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/**
 * Workspaces (Phase B): customer workspaces grouped under their
 * organization. Server loads ONLY the first page (20); search and
 * pagination fetch from GET /api/admin/workspaces.
 */
export default async function AdminWorkspacesPage() {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();

  const initialPage = await platformProvisioningService.listWorkspacesPage({
    page: 1,
    pageSize: 20,
  });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Workspaces"
        description="Every workspace across all organizations, grouped by customer. Edit, suspend or resume a workspace here; create new ones from the Organizations page."
      />
      <WorkspacesManager
        initialPage={
          JSON.parse(JSON.stringify(initialPage)) as ServerListPageData<AdminWorkspaceListRow>
        }
      />
    </div>
  );
}
