import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatLimit, formatNpr, formatUsageValue } from "@/features/admin/plan-format";
import { UpgradeRequestForm, type BillingPlanOption } from "@/features/settings/billing-actions";
import type { EffectiveEntitlements, OrganizationUsage } from "@/lib/entitlements";
import {
  ENTITLEMENT_REGISTRY,
  FEATURE_KEYS,
  QUANTITY_KEYS,
} from "@/lib/entitlements-registry";

function dateLabel(date: Date | null): string | null {
  return date
    ? date.toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "Asia/Kathmandu",
      })
    : null;
}

const STATUS_LABELS: Record<string, string> = {
  ACTIVE: "Active",
  PAST_DUE: "Past due",
  READ_ONLY: "Read-only",
  SUSPENDED: "Suspended",
  CANCELLED: "Cancelled",
};

/**
 * Settings → Plan & Usage (OWNER/ADMIN only — billing is not for
 * agents). Shows the organization's plan, status, expiry date with
 * days remaining, and real usage against its limits; upgrades and
 * renewals go through Nepal Tech (manual billing).
 */
export interface PlanUsageBilling {
  invoices: {
    id: string;
    number: string;
    status: string;
    total: number;
    balanceDue: number;
    dueAt: Date | null;
    issuedAt: Date | null;
  }[];
  pendingRequest: { planName: string; billingInterval: string } | null;
  plans: BillingPlanOption[];
  currentPlanId: string | null;
  pendingPlanName: string | null;
}

export function PlanUsage({
  effective,
  usage,
  workspaceId,
  billing,
  now,
}: {
  effective: EffectiveEntitlements;
  usage: OrganizationUsage;
  workspaceId?: string;
  billing?: PlanUsageBilling | null;
  /** Render instant from the server page (days-left math). */
  now: Date;
}) {
  const subscription = effective.subscription;
  const expiry = subscription?.currentPeriodEnd ?? null;
  const daysLeft = expiry
    ? Math.ceil((expiry.getTime() - now.getTime()) / (24 * 60 * 60 * 1000))
    : null;
  const expiryLabel = expiry
    ? daysLeft !== null && daysLeft < 0
      ? `Expired ${dateLabel(expiry)}`
      : `Expires ${dateLabel(expiry)}${daysLeft !== null ? ` (${daysLeft} day${daysLeft === 1 ? "" : "s"} left)` : ""}`
    : null;
  const statusWarning =
    subscription?.status === "PAST_DUE"
      ? "Payment is past due — please renew to avoid read-only access."
      : subscription?.status === "READ_ONLY"
        ? "Your plan has expired and the workspace is read-only. Incoming messages are still saved; renew to reply again."
        : subscription?.status === "SUSPENDED"
          ? "Your plan is suspended. Your data is safe — contact Nepal Tech to renew and restore access."
          : null;

  return (
    <Card id="plan-usage" className="scroll-mt-24">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>Plan &amp; usage</CardTitle>
          {effective.plan ? (
            <Badge variant="info">{effective.plan.name} plan</Badge>
          ) : (
            <Badge variant="warning">No plan assigned</Badge>
          )}
          {subscription ? (
            <>
              <Badge variant={subscription.status === "ACTIVE" ? "success" : "warning"}>
                {STATUS_LABELS[subscription.status] ?? subscription.status}
              </Badge>
              <Badge variant="muted">
                {subscription.billingInterval === "YEAR" ? "Yearly billing" : "Monthly billing"}
              </Badge>
              {expiryLabel ? (
                <Badge
                  variant={
                    daysLeft !== null && daysLeft < 0
                      ? "warning"
                      : daysLeft !== null && daysLeft <= 7
                        ? "warning"
                        : "outline"
                  }
                >
                  {expiryLabel}
                </Badge>
              ) : null}
            </>
          ) : null}
        </div>
        <CardDescription>
          {effective.plan
            ? `You are on the ${effective.plan.name} plan${expiryLabel ? ` — ${expiryLabel.toLowerCase()}` : ""}. Usage across all workspaces in your organization.`
            : "No plan assigned — contact Nepal Tech to activate a plan."}{" "}
          {billing?.pendingPlanName
            ? `A change to the ${billing.pendingPlanName} plan is scheduled at period end.`
            : "Request a plan change below, or contact Nepal Tech for seats/channels."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {statusWarning ? (
          <p className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300" role="alert">
            {statusWarning}
          </p>
        ) : null}
        <div className="grid gap-x-8 gap-y-3 md:grid-cols-2">
          {QUANTITY_KEYS.map((key) => {
            const limit = effective.values[key];
            const used = usage.byKey[key];
            const percent =
              typeof limit === "number" && limit > 0 && typeof used === "number"
                ? Math.min(100, Math.round((used / limit) * 100))
                : null;
            return (
              <div key={key}>
                <div className="flex items-baseline justify-between gap-2 text-sm">
                  <span className="text-muted-foreground">
                    {ENTITLEMENT_REGISTRY[key].label}
                  </span>
                  <span className="font-medium">
                    {typeof used === "number" ? formatUsageValue(key, used) : "—"} /{" "}
                    {formatLimit(key, limit)}
                  </span>
                </div>
                {percent !== null ? (
                  <div className="bg-muted mt-1.5 h-1.5 overflow-hidden rounded-full">
                    <div
                      className={
                        percent >= 100
                          ? "bg-destructive h-full rounded-full"
                          : percent >= 80
                            ? "bg-amber-500 h-full rounded-full"
                            : "bg-primary h-full rounded-full"
                      }
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {FEATURE_KEYS.map((key) => (
            <Badge
              key={key}
              variant={effective.values[key] ? "info" : "muted"}
              title={ENTITLEMENT_REGISTRY[key].description}
            >
              {ENTITLEMENT_REGISTRY[key].label}
              {effective.values[key] ? "" : " — not included"}
            </Badge>
          ))}
        </div>
        {billing && workspaceId ? (
          <div className="flex flex-col gap-4 border-t pt-4">
            <div>
              <p className="text-sm font-medium">Invoices</p>
              {billing.invoices.length === 0 ? (
                <p className="text-muted-foreground mt-1 text-sm">No invoices yet.</p>
              ) : (
                <ul className="mt-2 flex flex-col gap-1.5 text-sm">
                  {billing.invoices.map((invoice) => (
                    <li key={invoice.id} className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/settings/invoices/${invoice.id}`}
                        className="font-medium underline-offset-4 hover:underline"
                      >
                        {invoice.number}
                      </Link>
                      <Badge
                        variant={
                          invoice.status === "PAID"
                            ? "success"
                            : invoice.status === "OPEN"
                              ? "warning"
                              : "muted"
                        }
                      >
                        {invoice.status}
                      </Badge>
                      <span>{formatNpr(invoice.total)}</span>
                      {invoice.status === "OPEN" && invoice.balanceDue > 0 ? (
                        <span className="text-muted-foreground">
                          {formatNpr(invoice.balanceDue)} due
                          {invoice.dueAt ? ` by ${dateLabel(invoice.dueAt)}` : ""}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {billing.pendingRequest ? (
              <p className="rounded-lg border px-4 py-3 text-sm">
                Upgrade request pending: {billing.pendingRequest.planName} (
                {billing.pendingRequest.billingInterval === "YEAR" ? "yearly" : "monthly"}
                ). Nepal Tech will review it and send an invoice.
              </p>
            ) : (
              <UpgradeRequestForm
                workspaceId={workspaceId}
                plans={billing.plans}
                currentPlanId={billing.currentPlanId}
              />
            )}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
