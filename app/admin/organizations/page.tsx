import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import {
  OrganizationsManager,
  type AdminDeletedOrganizationRow,
  type AdminOrganizationRow,
} from "@/features/admin/organizations-manager";
import type { ServerListPageData } from "@/features/admin/use-server-list";
import { requirePlatformAdminPage } from "@/lib/platform-admin";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/** Serialize service rows (Dates) for the client component. */
function serialize<T>(value: unknown): ServerListPageData<T> {
  return JSON.parse(JSON.stringify(value)) as ServerListPageData<T>;
}

/**
 * Organizations (Phase B): customer provisioning root. Server loads
 * ONLY the first page (20) + first deleted page; search/filters/
 * pagination fetch from GET /api/admin/organizations.
 */
export default async function AdminOrganizationsPage() {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  const admin = await requirePlatformAdminPage();

  const [initialPage, initialDeleted] = await Promise.all([
    platformProvisioningService.listOrganizationsPage(
      { page: 1, pageSize: 20 },
      admin.id,
    ),
    platformProvisioningService.listOrganizationsPage(
      { status: "DELETED", page: 1, pageSize: 20 },
      admin.id,
    ),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Organizations"
        description="One organization per customer. Onboard a customer in one form — organization, owner and workspace together."
      />
      <OrganizationsManager
        initialPage={serialize<AdminOrganizationRow>(initialPage)}
        initialDeleted={serialize<AdminDeletedOrganizationRow>(initialDeleted)}
      />
    </div>
  );
}
