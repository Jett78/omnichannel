import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { UsersManager, type AdminUserRow } from "@/features/admin/users-manager";
import { requirePlatformAdminPage } from "@/lib/platform-admin";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

function toRow(user: {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  isPlatformAdmin: boolean;
  workspaceCount: number;
  roles: string[];
  hasPassword: boolean;
  createdAt: Date;
}): AdminUserRow {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    emailVerified: user.emailVerified,
    isPlatformAdmin: user.isPlatformAdmin,
    workspaceCount: user.workspaceCount,
    roles: user.roles as AdminUserRow["roles"],
    hasPassword: user.hasPassword,
    createdLabel: user.createdAt.toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
    }),
  };
}

/**
 * Users (Phase B): provision accounts, manage platform admins.
 * Server loads ONLY the platform admins (small) + the first page
 * (20) of regular users; search/filter/pagination fetch from
 * GET /api/admin/users — thousands of accounts never load at once.
 */
export default async function AdminUsersPage() {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  const admin = await requirePlatformAdminPage();

  const [platformAdmins, firstPage] = await Promise.all([
    platformProvisioningService.listPlatformAdmins(),
    platformProvisioningService.listUsersPage({ page: 1, pageSize: 20 }),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Users"
        description="Self-serve sign-up is closed — accounts are created here (set-password email) or by workspace invitation."
      />
      <UsersManager
        currentAdminId={admin.id}
        initialPlatformAdmins={platformAdmins.map(toRow)}
        initialPage={{
          items: firstPage.items.map(toRow),
          total: firstPage.total,
          page: firstPage.page,
          pageSize: firstPage.pageSize,
          totalPages: firstPage.totalPages,
        }}
      />
    </div>
  );
}
