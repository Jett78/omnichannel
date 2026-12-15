import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { UsersManager } from "@/features/admin/users-manager";
import { requirePlatformAdminPage } from "@/lib/platform-admin";

/**
 * Users (Phase B): provision accounts, manage platform admins.
 * Guard + header only — the manager fetches client-side via React
 * Query (platform admins whole, regular users server-paginated),
 * so thousands of accounts never load at once.
 */
export default async function AdminUsersPage() {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  const admin = await requirePlatformAdminPage();

  return (
    <div className="flex min-w-0 flex-col gap-5 sm:gap-6">
      <PageHeader variant="admin"
        title="Users"
        description="Self-serve sign-up is closed — accounts are created here (set-password email) or by workspace invitation."
      />
      <UsersManager currentAdminId={admin.id} />
    </div>
  );
}
