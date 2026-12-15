import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { OrganizationsManager } from "@/features/admin/organizations-manager";
import { requirePlatformAdminPage } from "@/lib/platform-admin";

/**
 * Organizations (Phase B): customer provisioning root. Data loads
 * client-side via React Query (GET /api/admin/organizations,
 * server-paginated); the sidebar prefetches page 1 on hover.
 */
export default async function AdminOrganizationsPage() {
  await connection();
  // Guard before any render — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();

  return (
    <div className="flex min-w-0 flex-col gap-5 sm:gap-6">
      <PageHeader variant="admin"
        title="Organizations"
        description="One organization per customer. Onboard a customer in one form — organization, owner and workspace together."
      />
      <OrganizationsManager />
    </div>
  );
}
