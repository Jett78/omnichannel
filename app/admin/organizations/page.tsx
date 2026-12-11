import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { OrganizationsManager } from "@/features/admin/organizations-manager";
import { requirePlatformAdminPage } from "@/lib/platform-admin";
import { platformPlansService } from "@/services/platform-plans.service";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/** Organizations (Phase B): customer provisioning root. */
export default async function AdminOrganizationsPage() {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();

  const [organizations, users, subscriptionRows] = await Promise.all([
    platformProvisioningService.listOrganizations(),
    platformProvisioningService.listUsers(),
    platformPlansService.listSubscriptions(),
  ]);
  const planLabelByOrg = new Map(
    subscriptionRows.map((row) => [
      row.organization.id,
      row.subscription
        ? `${row.subscription.plan.name} · ${row.subscription.status}`
        : null,
    ]),
  );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Organizations"
        description="One organization per customer. Create the organization, create the owner's account on the Users page, then create their workspace here."
      />
      <OrganizationsManager
        organizations={organizations.map((organization) => ({
          id: organization.id,
          name: organization.name,
          slug: organization.slug,
          createdLabel: organization.createdAt.toLocaleDateString("en-GB", {
            day: "numeric",
            month: "short",
            year: "numeric",
          }),
          workspaceCount: organization.workspaceCount,
          memberCount: organization.memberCount,
          planLabel: planLabelByOrg.get(organization.id) ?? null,
          workspaces: organization.workspaces,
        }))}
        owners={users.map((user) => ({ id: user.id, name: user.name, email: user.email }))}
      />
    </div>
  );
}
