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
  const admin = await requirePlatformAdminPage();

  const [organizations, deletedOrganizations, users, subscriptionRows] = await Promise.all([
    platformProvisioningService.listOrganizations(admin.id),
    platformProvisioningService.listDeletedOrganizations(),
    platformProvisioningService.listUsers(),
    platformPlansService.listSubscriptions(),
  ]);
  const planByOrg = new Map(
    subscriptionRows.map((row) => [
      row.organization.id,
      row.subscription
        ? { planName: row.subscription.plan.name, planStatus: row.subscription.status }
        : { planName: null, planStatus: null },
    ]),
  );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Organizations"
        description="One organization per customer. Onboard a customer in one form — organization, owner and workspace together."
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
          currentAdminIsMember: organization.currentAdminIsMember,
          planName: planByOrg.get(organization.id)?.planName ?? null,
          planStatus: planByOrg.get(organization.id)?.planStatus ?? null,
          workspaces: organization.workspaces,
        }))}
        deletedOrganizations={deletedOrganizations.map((organization) => ({
          id: organization.id,
          name: organization.name,
          slug: organization.slug,
          planName: organization.planName,
          planStatus: organization.planStatus,
          workspaceCount: organization.workspaceCount,
          channelCount: organization.channelCount,
          conversationCount: organization.conversationCount,
          deletedLabel: organization.deletedAt
            ? organization.deletedAt.toLocaleDateString("en-GB", {
                day: "numeric",
                month: "short",
                year: "numeric",
              })
            : "",
          deletedByEmail: organization.deletedByEmail,
        }))}
        owners={users.map((user) => ({ id: user.id, name: user.name, email: user.email }))}
      />
    </div>
  );
}
