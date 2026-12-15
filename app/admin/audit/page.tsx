import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { AuditManager } from "@/features/admin/audit-manager";
import { requirePlatformAdminPage } from "@/lib/platform-admin";

/**
 * Platform audit log (Phase B): read-only superadmin action trail.
 * Guard + header render on the server; entries load client-side via
 * React Query (GET /api/admin/audit) so revisits render from cache.
 */
export default async function AdminAuditPage() {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Audit log"
        description="Latest 100 platform actions — provisioning, grants, and revocations."
      />
      <AuditManager />
    </div>
  );
}
