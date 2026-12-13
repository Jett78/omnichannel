import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { BillingManager } from "@/features/admin/billing-manager";
import { requirePlatformAdminPage } from "@/lib/platform-admin";
import { prisma } from "@/lib/prisma";
import { billingService } from "@/services/billing.service";

function dateLabel(date: Date | null): string | null {
  return date
    ? date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })
    : null;
}

/** Billing (Phase E, manual-first): invoices, payments, upgrade requests. */
export default async function AdminBillingPage() {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();

  const [invoices, payments, requests, organizations] = await Promise.all([
    billingService.listInvoices(),
    billingService.listPayments(),
    billingService.listBillingRequests(),
    // Create-invoice picker: soft-deleted organizations excluded
    // (their invoice/payment history below stays visible).
    prisma.organization.findMany({
      where: { deletedAt: null },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true },
    }),
  ]);
  const now = new Date();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Billing"
        description="Manual billing: issue invoices, record offline payments, review upgrade requests. Full payment activates or extends the subscription."
      />
      <BillingManager
        organizations={organizations}
        invoices={invoices.map((invoice) => ({
          id: invoice.id,
          number: invoice.number,
          organizationName: invoice.organization.name,
          kind: invoice.kind,
          status: invoice.status,
          total: invoice.total,
          paidAmount: invoice.paidAmount,
          balanceDue: invoice.balanceDue,
          dueAtLabel: dateLabel(invoice.dueAt),
          paidAtLabel: dateLabel(invoice.paidAt),
          overdue:
            invoice.status === "OPEN" && invoice.dueAt !== null && invoice.dueAt < now,
          lineItems: invoice.lineItems,
        }))}
        payments={payments.map((payment) => ({
          id: payment.id,
          organizationName: payment.organization.name,
          invoiceNumber: payment.invoice?.number ?? null,
          amount: payment.amount,
          method: payment.method,
          status: payment.status,
          providerRef: payment.providerRef,
          paidAtLabel: dateLabel(payment.paidAt) ?? "",
        }))}
        requests={requests.map((request) => ({
          id: request.id,
          organizationName: request.organization.name,
          planName: request.requestedPlan.name,
          billingInterval: request.billingInterval,
          status: request.status,
          note: request.note,
          requestedByEmail: request.requestedBy.email,
          createdAtLabel: dateLabel(request.createdAt) ?? "",
        }))}
      />
    </div>
  );
}
