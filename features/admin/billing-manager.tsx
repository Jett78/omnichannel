"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fetchAdminJson, invalidateAdminQueries } from "@/features/admin/admin-queries";
import { AdminListSkeleton } from "@/features/admin/admin-skeletons";
import { OrganizationPicker } from "@/features/admin/organization-picker";
import { adminFetch, formatNpr } from "@/features/admin/plan-format";

export interface AdminInvoiceRow {
  id: string;
  number: string;
  organizationName: string;
  kind: string;
  status: string;
  total: number;
  paidAmount: number;
  balanceDue: number;
  dueAtLabel: string | null;
  paidAtLabel: string | null;
  overdue: boolean;
  lineItems: { description: string; quantity: number; unitAmount: number; amount: number }[];
}

export interface AdminPaymentRow {
  id: string;
  organizationName: string;
  invoiceNumber: string | null;
  amount: number;
  method: string;
  status: string;
  providerRef: string | null;
  paidAtLabel: string;
}

export interface AdminBillingRequestRow {
  id: string;
  organizationName: string;
  planName: string;
  billingInterval: string;
  status: string;
  note: string | null;
  requestedByEmail: string;
  createdAtLabel: string;
}

const selectClass = "border-input bg-background mt-1.5 h-9 w-full rounded-md border px-3 text-sm";

/** Raw API rows: dates arrive as ISO strings, labels computed here. */
interface InvoiceApiRow {
  id: string;
  number: string;
  organization: { name: string };
  kind: string;
  status: string;
  total: number;
  paidAmount: number;
  balanceDue: number;
  dueAt: string | null;
  paidAt: string | null;
  lineItems: { description: string; quantity: number; unitAmount: number; amount: number }[];
}

interface PaymentApiRow {
  id: string;
  organization: { name: string };
  invoice: { number: string } | null;
  amount: number;
  method: string;
  status: string;
  providerRef: string | null;
  paidAt: string | null;
}

interface BillingRequestApiRow {
  id: string;
  organization: { name: string };
  requestedPlan: { name: string };
  billingInterval: string;
  status: string;
  note: string | null;
  requestedBy: { email: string };
  createdAt: string;
}

function dateLabel(iso: string | null): string | null {
  return iso
    ? new Date(iso).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : null;
}

function statusVariant(status: string) {
  switch (status) {
    case "PAID":
    case "SUCCEEDED":
    case "APPROVED":
      return "success" as const;
    case "OPEN":
    case "PENDING":
      return "warning" as const;
    case "VOID":
    case "REJECTED":
    case "REFUNDED":
    case "FAILED":
      return "destructive" as const;
    default:
      return "muted" as const;
  }
}

/**
 * Billing console (Phase E, manual-first): invoices, recorded
 * payments and customer upgrade requests. Customers pay offline;
 * recording a payment here is what activates/extends a plan.
 * Loads client-side via React Query — the three billing GETs in
 * parallel, labels/overdue computed from the ISO
 * dates; mutations invalidate billing/subscriptions/overview.
 */
export function BillingManager() {
  const queryClient = useQueryClient();
  // Three parallel queries under billing subkeys (the "billing"
  // invalidation scope covers all of them by prefix).
  const invoicesQuery = useQuery({
    queryKey: ["admin", "billing", "invoices"],
    queryFn: async (): Promise<AdminInvoiceRow[]> => {
      const data = await fetchAdminJson<{ invoices: InvoiceApiRow[] }>(
        "/api/admin/billing/invoices",
        "Could not load billing.",
      );
      const now = new Date();
      return data.invoices.map((invoice) => ({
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
          invoice.status === "OPEN" && invoice.dueAt !== null && new Date(invoice.dueAt) < now,
        lineItems: invoice.lineItems,
      }));
    },
  });
  const paymentsQuery = useQuery({
    queryKey: ["admin", "billing", "payments"],
    queryFn: async (): Promise<AdminPaymentRow[]> => {
      const data = await fetchAdminJson<{ payments: PaymentApiRow[] }>(
        "/api/admin/billing/payments",
        "Could not load billing.",
      );
      return data.payments.map((payment) => ({
        id: payment.id,
        organizationName: payment.organization.name,
        invoiceNumber: payment.invoice?.number ?? null,
        amount: payment.amount,
        method: payment.method,
        status: payment.status,
        providerRef: payment.providerRef,
        paidAtLabel: dateLabel(payment.paidAt) ?? "",
      }));
    },
  });
  const requestsQuery = useQuery({
    queryKey: ["admin", "billing", "requests"],
    queryFn: async (): Promise<AdminBillingRequestRow[]> => {
      const data = await fetchAdminJson<{ requests: BillingRequestApiRow[] }>(
        "/api/admin/billing/requests",
        "Could not load billing.",
      );
      return data.requests.map((request) => ({
        id: request.id,
        organizationName: request.organization.name,
        planName: request.requestedPlan.name,
        billingInterval: request.billingInterval,
        status: request.status,
        note: request.note,
        requestedByEmail: request.requestedBy.email,
        createdAtLabel: dateLabel(request.createdAt) ?? "",
      }));
    },
  });
  const invoices = invoicesQuery.data ?? [];
  const payments = paymentsQuery.data ?? [];
  const requests = requestsQuery.data ?? [];
  const billingLoading =
    invoicesQuery.isPending || paymentsQuery.isPending || requestsQuery.isPending;
  const billingError = invoicesQuery.error ?? paymentsQuery.error ?? requestsQuery.error;
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [payDrafts, setPayDrafts] = useState<
    Record<string, { amount: string; method: string; providerRef: string }>
  >({});
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [createDraft, setCreateDraft] = useState({
    organizationId: "",
    taxRatePercent: "0",
    dueInDays: "7",
    notes: "",
    issueImmediately: true,
    items: [{ description: "", quantity: "1", unitAmount: "" }],
  });

  async function run(action: string, fn: () => Promise<string | null>, done?: string) {
    setError(null);
    setNotice(null);
    setPending(action);
    const failure = await fn();
    setPending(null);
    if (failure) {
      setError(failure);
      return false;
    }
    if (done) setNotice(done);
    void invalidateAdminQueries(queryClient, "billing", "subscriptions", "overview");
    return true;
  }

  function payDraft(invoice: AdminInvoiceRow) {
    return (
      payDrafts[invoice.id] ?? {
        amount: String(invoice.balanceDue),
        method: "MANUAL_BANK",
        providerRef: "",
      }
    );
  }

  async function createInvoice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!createDraft.organizationId) {
      setError("Choose the organization.");
      return;
    }
    await run(
      "create-invoice",
      () =>
        adminFetch("/api/admin/billing/invoices", "POST", {
          organizationId: createDraft.organizationId,
          lineItems: createDraft.items.map((item) => ({
            description: item.description,
            quantity: Number(item.quantity) || 1,
            unitAmount: Number(item.unitAmount) || 0,
          })),
          taxRatePercent: Number(createDraft.taxRatePercent) || 0,
          dueInDays: Number(createDraft.dueInDays) || 7,
          notes: createDraft.notes || null,
          issueImmediately: createDraft.issueImmediately,
        }),
      "Invoice created.",
    );
  }

  const pendingRequests = requests.filter((r) => r.status === "PENDING");

  return (
    <div className="flex flex-col gap-6">
      {notice ? <p className="rounded-lg border px-4 py-3 text-sm">{notice}</p> : null}
      {error ? (
        <p className="border-destructive/40 bg-destructive/5 text-destructive rounded-lg border px-4 py-3 text-sm">
          {error}
        </p>
      ) : null}

      {billingLoading ? (
        <AdminListSkeleton />
      ) : billingError ? (
        <div className="bg-card flex flex-col items-center gap-3 rounded-2xl border px-4 py-10 text-center">
          <p className="text-destructive text-sm" role="alert">
            {billingError instanceof Error ? billingError.message : "Could not load billing."}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void invoicesQuery.refetch();
              void paymentsQuery.refetch();
              void requestsQuery.refetch();
            }}
          >
            Retry
          </Button>
        </div>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Upgrade requests</CardTitle>
              <CardDescription>
                Customers ask for a plan from Settings → Plan &amp; Usage. Approving generates their
                invoice; the plan activates when payment is recorded.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {requests.length === 0 ? (
                <p className="text-muted-foreground text-sm">No upgrade requests yet.</p>
              ) : (
                requests.map((request) => (
                  <div
                    key={request.id}
                    className="flex flex-wrap items-end gap-3 rounded-lg border px-4 py-3"
                  >
                    <div className="min-w-56 flex-1">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                        {request.organizationName} → {request.planName}
                        <Badge variant="outline">{request.billingInterval}</Badge>
                        <Badge variant={statusVariant(request.status)}>{request.status}</Badge>
                      </p>
                      <p className="text-muted-foreground mt-1 text-xs">
                        Requested by {request.requestedByEmail} · {request.createdAtLabel}
                        {request.note ? ` · “${request.note}”` : ""}
                      </p>
                    </div>
                    {request.status === "PENDING" ? (
                      <>
                        <div className="w-56">
                          <Label htmlFor={`review-note-${request.id}`}>Note (optional)</Label>
                          <Input
                            id={`review-note-${request.id}`}
                            className="mt-1.5"
                            value={reviewNotes[request.id] ?? ""}
                            onChange={(e) =>
                              setReviewNotes({ ...reviewNotes, [request.id]: e.target.value })
                            }
                          />
                        </div>
                        <Button
                          disabled={pending === `approve-${request.id}`}
                          onClick={() =>
                            run(
                              `approve-${request.id}`,
                              () =>
                                adminFetch(
                                  `/api/admin/billing/requests/${request.id}/approve`,
                                  "POST",
                                  { reviewNote: reviewNotes[request.id] || null },
                                ),
                              "Request approved — invoice generated.",
                            )
                          }
                        >
                          Approve + invoice
                        </Button>
                        <Button
                          variant="outline"
                          disabled={pending === `reject-${request.id}`}
                          onClick={() =>
                            run(
                              `reject-${request.id}`,
                              () =>
                                adminFetch(
                                  `/api/admin/billing/requests/${request.id}/reject`,
                                  "POST",
                                  { reviewNote: reviewNotes[request.id] || null },
                                ),
                              "Request rejected.",
                            )
                          }
                        >
                          Reject
                        </Button>
                      </>
                    ) : null}
                  </div>
                ))
              )}
              {pendingRequests.length > 0 ? (
                <p className="text-muted-foreground text-xs">
                  {pendingRequests.length} pending — superadmins were emailed when each arrived.
                </p>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Create invoice</CardTitle>
              <CardDescription>
                Manual invoice for any organization. Totals are computed server-side; issuing emails
                the organization owners.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={createInvoice} className="flex flex-col gap-4">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="min-w-56 flex-1">
                    <Label htmlFor="invoice-org">Organization</Label>
                    <OrganizationPicker
                      id="invoice-org"
                      className="mt-1.5"
                      value={createDraft.organizationId}
                      onChange={(organizationId) =>
                        setCreateDraft({ ...createDraft, organizationId })
                      }
                    />
                  </div>
                  <div className="w-32">
                    <Label htmlFor="invoice-tax">Tax %</Label>
                    <Input
                      id="invoice-tax"
                      className="mt-1.5"
                      type="number"
                      min={0}
                      max={100}
                      step="0.01"
                      value={createDraft.taxRatePercent}
                      onChange={(e) =>
                        setCreateDraft({ ...createDraft, taxRatePercent: e.target.value })
                      }
                    />
                  </div>
                  <div className="w-32">
                    <Label htmlFor="invoice-due">Due in days</Label>
                    <Input
                      id="invoice-due"
                      className="mt-1.5"
                      type="number"
                      min={0}
                      max={365}
                      value={createDraft.dueInDays}
                      onChange={(e) =>
                        setCreateDraft({ ...createDraft, dueInDays: e.target.value })
                      }
                    />
                  </div>
                  <label className="flex h-9 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={createDraft.issueImmediately}
                      onChange={(e) =>
                        setCreateDraft({ ...createDraft, issueImmediately: e.target.checked })
                      }
                    />
                    Issue immediately
                  </label>
                </div>
                {createDraft.items.map((item, index) => (
                  <div key={index} className="flex flex-wrap items-end gap-3">
                    <div className="min-w-64 flex-1">
                      <Label htmlFor={`item-desc-${index}`}>Line item {index + 1}</Label>
                      <Input
                        id={`item-desc-${index}`}
                        className="mt-1.5"
                        placeholder="Description"
                        value={item.description}
                        onChange={(e) => {
                          const items = [...createDraft.items];
                          items[index] = { ...item, description: e.target.value };
                          setCreateDraft({ ...createDraft, items });
                        }}
                        required
                      />
                    </div>
                    <div className="w-24">
                      <Label htmlFor={`item-qty-${index}`}>Qty</Label>
                      <Input
                        id={`item-qty-${index}`}
                        className="mt-1.5"
                        type="number"
                        min={1}
                        value={item.quantity}
                        onChange={(e) => {
                          const items = [...createDraft.items];
                          items[index] = { ...item, quantity: e.target.value };
                          setCreateDraft({ ...createDraft, items });
                        }}
                      />
                    </div>
                    <div className="w-40">
                      <Label htmlFor={`item-amount-${index}`}>Unit amount (Rs)</Label>
                      <Input
                        id={`item-amount-${index}`}
                        className="mt-1.5"
                        type="number"
                        value={item.unitAmount}
                        onChange={(e) => {
                          const items = [...createDraft.items];
                          items[index] = { ...item, unitAmount: e.target.value };
                          setCreateDraft({ ...createDraft, items });
                        }}
                        required
                      />
                    </div>
                    {createDraft.items.length > 1 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() =>
                          setCreateDraft({
                            ...createDraft,
                            items: createDraft.items.filter((_, i) => i !== index),
                          })
                        }
                      >
                        Remove
                      </Button>
                    ) : null}
                  </div>
                ))}
                <div className="flex flex-wrap items-end gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() =>
                      setCreateDraft({
                        ...createDraft,
                        items: [
                          ...createDraft.items,
                          { description: "", quantity: "1", unitAmount: "" },
                        ],
                      })
                    }
                  >
                    Add line item
                  </Button>
                  <div className="min-w-56 flex-1">
                    <Label htmlFor="invoice-notes">Notes (optional)</Label>
                    <Input
                      id="invoice-notes"
                      className="mt-1.5"
                      value={createDraft.notes}
                      onChange={(e) => setCreateDraft({ ...createDraft, notes: e.target.value })}
                    />
                  </div>
                  <Button type="submit" disabled={pending === "create-invoice"}>
                    Create invoice
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Invoices</CardTitle>
              <CardDescription>
                Record a payment when money arrives offline. Full payment activates/extends the
                subscription; partial payment only reduces the balance.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {invoices.length === 0 ? (
                <p className="text-muted-foreground text-sm">No invoices yet.</p>
              ) : (
                invoices.map((invoice) => {
                  const draft = payDraft(invoice);
                  return (
                    <div key={invoice.id} className="rounded-lg border px-4 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-semibold">{invoice.number}</p>
                        <Badge variant={statusVariant(invoice.status)}>{invoice.status}</Badge>
                        <Badge variant="outline">{invoice.kind}</Badge>
                        {invoice.overdue ? <Badge variant="destructive">Overdue</Badge> : null}
                        <span className="text-muted-foreground text-sm">
                          {invoice.organizationName}
                        </span>
                        <span className="ml-auto text-sm font-medium">
                          {formatNpr(invoice.total)}
                          {invoice.status === "OPEN" && invoice.paidAmount > 0
                            ? ` · ${formatNpr(invoice.balanceDue)} due`
                            : ""}
                        </span>
                      </div>
                      <p className="text-muted-foreground mt-1 text-xs">
                        {invoice.lineItems
                          .map((item) => `${item.description} — ${formatNpr(item.amount)}`)
                          .join(" · ")}
                        {invoice.dueAtLabel ? ` · Due ${invoice.dueAtLabel}` : ""}
                        {invoice.paidAtLabel ? ` · Paid ${invoice.paidAtLabel}` : ""}
                      </p>
                      {invoice.status === "DRAFT" || invoice.status === "OPEN" ? (
                        <div className="mt-3 flex flex-wrap items-end gap-3">
                          {invoice.status === "DRAFT" ? (
                            <Button
                              variant="outline"
                              disabled={pending === `issue-${invoice.id}`}
                              onClick={() =>
                                run(
                                  `issue-${invoice.id}`,
                                  () =>
                                    adminFetch(
                                      `/api/admin/billing/invoices/${invoice.id}/issue`,
                                      "POST",
                                      { dueInDays: 7 },
                                    ),
                                  "Invoice issued.",
                                )
                              }
                            >
                              Issue
                            </Button>
                          ) : (
                            <>
                              <div className="w-36">
                                <Label htmlFor={`pay-amount-${invoice.id}`}>Amount (Rs)</Label>
                                <Input
                                  id={`pay-amount-${invoice.id}`}
                                  className="mt-1.5"
                                  type="number"
                                  min={0}
                                  value={draft.amount}
                                  onChange={(e) =>
                                    setPayDrafts({
                                      ...payDrafts,
                                      [invoice.id]: { ...draft, amount: e.target.value },
                                    })
                                  }
                                />
                              </div>
                              <div className="w-44">
                                <Label htmlFor={`pay-method-${invoice.id}`}>Method</Label>
                                <select
                                  id={`pay-method-${invoice.id}`}
                                  className={selectClass}
                                  value={draft.method}
                                  onChange={(e) =>
                                    setPayDrafts({
                                      ...payDrafts,
                                      [invoice.id]: { ...draft, method: e.target.value },
                                    })
                                  }
                                >
                                  <option value="MANUAL_BANK">Bank transfer</option>
                                  <option value="MANUAL_CASH">Cash</option>
                                  <option value="MANUAL_OTHER">Other</option>
                                </select>
                              </div>
                              <div className="w-48">
                                <Label htmlFor={`pay-ref-${invoice.id}`}>Reference</Label>
                                <Input
                                  id={`pay-ref-${invoice.id}`}
                                  className="mt-1.5"
                                  placeholder="Bank ref (optional)"
                                  value={draft.providerRef}
                                  onChange={(e) =>
                                    setPayDrafts({
                                      ...payDrafts,
                                      [invoice.id]: { ...draft, providerRef: e.target.value },
                                    })
                                  }
                                />
                              </div>
                              <Button
                                disabled={pending === `pay-${invoice.id}`}
                                onClick={() =>
                                  run(
                                    `pay-${invoice.id}`,
                                    () =>
                                      adminFetch(
                                        `/api/admin/billing/invoices/${invoice.id}/payments`,
                                        "POST",
                                        {
                                          amount: Number(draft.amount) || 0,
                                          method: draft.method,
                                          providerRef: draft.providerRef || null,
                                        },
                                      ),
                                    "Payment recorded.",
                                  )
                                }
                              >
                                Record payment
                              </Button>
                            </>
                          )}
                          <Button
                            variant="ghost"
                            disabled={pending === `void-${invoice.id}`}
                            onClick={() =>
                              run(
                                `void-${invoice.id}`,
                                () =>
                                  adminFetch(
                                    `/api/admin/billing/invoices/${invoice.id}/void`,
                                    "POST",
                                  ),
                                "Invoice voided.",
                              )
                            }
                          >
                            Void
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Payments</CardTitle>
              <CardDescription>Every recorded payment, newest first.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {payments.length === 0 ? (
                <p className="text-muted-foreground text-sm">No payments recorded yet.</p>
              ) : (
                payments.map((payment) => (
                  <div
                    key={payment.id}
                    className="flex flex-wrap items-center gap-2 rounded-lg border px-4 py-2.5 text-sm"
                  >
                    <span className="font-medium">{formatNpr(payment.amount)}</span>
                    <Badge variant={statusVariant(payment.status)}>{payment.status}</Badge>
                    <Badge variant="outline">{payment.method}</Badge>
                    <span className="text-muted-foreground">
                      {payment.organizationName}
                      {payment.invoiceNumber ? ` · ${payment.invoiceNumber}` : ""}
                      {payment.providerRef ? ` · ref ${payment.providerRef}` : ""} ·{" "}
                      {payment.paidAtLabel}
                    </span>
                    {payment.status === "SUCCEEDED" ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="ml-auto"
                        disabled={pending === `refund-${payment.id}`}
                        onClick={() =>
                          run(
                            `refund-${payment.id}`,
                            () =>
                              adminFetch(
                                `/api/admin/billing/payments/${payment.id}/refund`,
                                "POST",
                              ),
                            "Payment marked refunded.",
                          )
                        }
                      >
                        Refund
                      </Button>
                    ) : null}
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
