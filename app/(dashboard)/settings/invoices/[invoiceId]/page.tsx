import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatNpr } from "@/features/admin/plan-format";
import { getActiveWorkspace } from "@/lib/active-workspace";
import { getCurrentUser } from "@/lib/auth";
import { hasPermission } from "@/lib/permissions";
import { billingService } from "@/services/billing.service";
import { workspaceService } from "@/services/workspace.service";

function dateLabel(date: Date | null): string {
  return date
    ? date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })
    : "—";
}

/**
 * Customer invoice view (Phase E) — print-friendly. OWNER/ADMIN of
 * the active workspace only; another organization's invoice 404s.
 */
export default async function InvoicePage({
  params,
}: {
  params: Promise<{ invoiceId: string }>;
}) {
  const { invoiceId } = await params;
  const user = await getCurrentUser();
  if (!user) redirect("/api/session-expired");

  const active = await getActiveWorkspace(user.id);
  if (!active) redirect("/onboarding");

  const members = await workspaceService.listMembers(user.id, active.id);
  const currentMember = members.find((m) => m.user.id === user.id);
  if (!currentMember || !hasPermission(currentMember.role, "workspace.update")) {
    notFound();
  }

  const invoice = await billingService
    .getCustomerInvoice(active.organizationId, invoiceId)
    .catch(() => null);
  if (!invoice) notFound();

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <Link
        href="/settings"
        className="text-muted-foreground hover:text-foreground flex items-center gap-1.5 text-sm print:hidden"
      >
        <ArrowLeft className="size-4" /> Back to settings
      </Link>

      <Card className="print:border-0">
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-lg font-bold">Nepal Tech</p>
              <p className="text-muted-foreground text-sm">Unified Omnichannel Inbox</p>
            </div>
            <div className="text-right">
              <CardTitle>Invoice {invoice.number}</CardTitle>
              <Badge
                variant={
                  invoice.status === "PAID"
                    ? "success"
                    : invoice.status === "OPEN"
                      ? "warning"
                      : "muted"
                }
                className="mt-1.5"
              >
                {invoice.status}
              </Badge>
            </div>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <div className="grid gap-3 text-sm sm:grid-cols-3">
            <div>
              <p className="text-muted-foreground">Billed to</p>
              <p className="font-medium">{invoice.organization.name}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Issued</p>
              <p className="font-medium">{dateLabel(invoice.issuedAt)}</p>
            </div>
            <div>
              <p className="text-muted-foreground">
                {invoice.status === "PAID" ? "Paid" : "Due"}
              </p>
              <p className="font-medium">
                {dateLabel(invoice.status === "PAID" ? invoice.paidAt : invoice.dueAt)}
              </p>
            </div>
          </div>

          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left">
                <th className="py-2 font-medium">Description</th>
                <th className="py-2 text-right font-medium">Qty</th>
                <th className="py-2 text-right font-medium">Unit</th>
                <th className="py-2 text-right font-medium">Amount</th>
              </tr>
            </thead>
            <tbody>
              {invoice.lineItems.map((item) => (
                <tr key={item.id} className="border-b last:border-0">
                  <td className="py-2.5">{item.description}</td>
                  <td className="py-2.5 text-right">{item.quantity}</td>
                  <td className="py-2.5 text-right">{formatNpr(item.unitAmount)}</td>
                  <td className="py-2.5 text-right">{formatNpr(item.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="ml-auto flex w-full max-w-xs flex-col gap-1.5 text-sm">
            <p className="flex justify-between">
              <span className="text-muted-foreground">Subtotal</span>
              <span>{formatNpr(invoice.subtotal)}</span>
            </p>
            {invoice.taxAmount !== 0 ? (
              <p className="flex justify-between">
                <span className="text-muted-foreground">
                  Tax ({invoice.taxRatePercent}%)
                </span>
                <span>{formatNpr(invoice.taxAmount)}</span>
              </p>
            ) : null}
            <p className="flex justify-between border-t pt-1.5 font-semibold">
              <span>Total ({invoice.currency})</span>
              <span>{formatNpr(invoice.total)}</span>
            </p>
            {invoice.paidAmount > 0 ? (
              <p className="flex justify-between">
                <span className="text-muted-foreground">Paid</span>
                <span>{formatNpr(invoice.paidAmount)}</span>
              </p>
            ) : null}
            {invoice.status === "OPEN" ? (
              <p className="flex justify-between font-medium">
                <span>Balance due</span>
                <span>{formatNpr(invoice.balanceDue)}</span>
              </p>
            ) : null}
          </div>

          {invoice.payments.length > 0 ? (
            <div>
              <p className="text-sm font-medium">Payments</p>
              <ul className="text-muted-foreground mt-1.5 flex flex-col gap-1 text-sm">
                {invoice.payments.map((payment) => (
                  <li key={payment.id}>
                    {formatNpr(payment.amount)} · {payment.method} · {payment.status} ·{" "}
                    {dateLabel(payment.paidAt)}
                    {payment.providerRef ? ` · ref ${payment.providerRef}` : ""}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {invoice.notes ? (
            <p className="text-muted-foreground text-sm">{invoice.notes}</p>
          ) : null}

          {invoice.status === "OPEN" ? (
            <p className="rounded-lg border px-4 py-3 text-sm print:hidden">
              Payment is by bank transfer or cash — contact Nepal Tech for payment details
              and quote invoice {invoice.number}. Your plan activates or extends as soon as
              payment is recorded.
            </p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
