import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { UsersManager } from "@/features/admin/users-manager";
import { requirePlatformAdminPage } from "@/lib/platform-admin";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/** Users (Phase B): provision accounts, manage platform admins. */
export default async function AdminUsersPage() {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  const admin = await requirePlatformAdminPage();

  const users = await platformProvisioningService.listUsers();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Users"
        description="Self-serve sign-up is closed — accounts are created here (set-password email) or by workspace invitation."
      />
      <UsersManager
        currentAdminId={admin.id}
        users={users.map((user) => ({
          id: user.id,
          name: user.name,
          email: user.email,
          emailVerified: user.emailVerified,
          isPlatformAdmin: user.isPlatformAdmin,
          workspaceCount: user.workspaceCount,
          roles: user.roles,
          hasPassword: user.hasPassword,
          createdLabel: user.createdAt.toLocaleDateString("en-GB", {
            day: "numeric",
            month: "short",
            year: "numeric",
          }),
        }))}
      />
    </div>
  );
}
