import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { BillingManager } from "@/features/admin/billing-manager";
import { requirePlatformAdminPage } from "@/lib/platform-admin";

/**
 * Billing (Phase E, manual-first): invoices, payments, upgrade
 * requests. Guard + header only — the manager fetches client-side
 * via React Query (GET /api/admin/billing/{invoices,payments,requests});
 * the create-invoice organization picker searches server-side.
 */
export default async function AdminBillingPage() {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Billing"
        description="Manual billing: issue invoices, record offline payments, review upgrade requests. Full payment activates or extends the subscription."
      />
      <BillingManager />
    </div>
  );
}
