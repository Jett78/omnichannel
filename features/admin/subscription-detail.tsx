"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Building2 } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { adminKeys, fetchAdminJson } from "@/features/admin/admin-queries";
import { AdminDetailSkeleton } from "@/features/admin/admin-skeletons";
import { formatLimit, formatNpr, formatUsageValue } from "@/features/admin/plan-format";
import { SubscriptionDetailManager } from "@/features/admin/subscriptions-manager";
import {
  ENTITLEMENT_REGISTRY,
  FEATURE_KEYS,
  QUANTITY_KEYS,
  type EntitlementKey,
  type EntitlementValue,
} from "@/lib/entitlements-registry";

/** ISO date string from the API (or null) → display label. */
function dateLabel(date: string | null): string | null {
  return date
    ? new Date(date).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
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

/** Whole days from now until an ISO date (negative = past). */
function daysUntil(date: string | null): number | null {
  if (!date) return null;
  return Math.ceil((new Date(date).getTime() - Date.now()) / 86_400_000);
}

interface PlanSummary {
  id: string;
  code: string;
  version: number;
  name: string;
}

/** Serialized shape of GET /api/admin/subscriptions/detail/[organizationId]. */
interface SubscriptionDetailData {
  detail: {
    organization: { id: string; name: string; slug: string };
    row: {
      organization: { id: string; name: string; slug: string };
      subscription: {
        id: string;
        plan: PlanSummary;
        status: string;
        billingInterval: string;
        enforcementMode: string;
        currentPeriodStart: string | null;
        currentPeriodEnd: string | null;
        pendingPlanId: string | null;
        pendingInterval: string | null;
      } | null;
      overrides: Array<{
        id: string;
        workspaceId: string | null;
        key: string;
        value: number | boolean | null;
        reason: string;
        expiresAt: string | null;
      }>;
    };
    effective: {
      subscription: { graceEndsAt: string | null } | null;
      values: Record<EntitlementKey, EntitlementValue>;
      sources: Record<EntitlementKey, string>;
    };
    usage: { byKey: Partial<Record<EntitlementKey, number>> };
    history: Array<{
      id: string;
      plan: PlanSummary;
      status: string;
      currentPeriodStart: string | null;
      currentPeriodEnd: string | null;
      createdAt: string;
    }>;
    invoices: Array<{
      id: string;
      number: string;
      status: string;
      kind: string;
      total: number;
      issuedAt: string | null;
      dueAt: string | null;
      paidAt: string | null;
      createdAt: string;
    }>;
    payments: Array<{
      id: string;
      amount: number;
      method: string;
      status: string;
      providerRef: string | null;
      paidAt: string | null;
      invoice: { number: string } | null;
    }>;
  };
  plans: Array<
    PlanSummary & {
      status: string;
      prices: { interval: string; amount: number }[];
    }
  >;
}

function isNotFound(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const status = (error as { status?: unknown }).status;
  if (status === 404) return true;
  return error instanceof Error && /not found/i.test(error.message);
}

/**
 * Subscription detail: everything for one organization — plan,
 * lifecycle dates, usage vs limits, actions (assign/change, status,
 * enforcement, billing, overrides), history, invoices.
 * Data comes from GET /api/admin/subscriptions/detail/[organizationId]
 * via React Query, so revisiting the page renders from cache while
 * it refetches.
 */
export function SubscriptionDetail({ organizationId }: { organizationId: string }) {
  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: adminKeys.subscriptionDetail(organizationId),
    queryFn: () =>
      fetchAdminJson<SubscriptionDetailData>(
        `/api/admin/subscriptions/detail/${encodeURIComponent(organizationId)}`,
        "Could not load this subscription.",
      ),
  });

  if (isPending) return <AdminDetailSkeleton />;

  if (!data) {
    const notFound = isNotFound(error);
    return (
      <div className="flex flex-col gap-6">
        <div>
          <Link
            href="/admin/subscriptions"
            className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-sm"
          >
            <ArrowLeft className="size-4" /> All subscriptions
          </Link>
        </div>
        <div className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3">
          <p className="text-destructive text-sm" role="alert">
            {notFound
              ? "Organization not found. It may have been deleted."
              : error instanceof Error
                ? error.message
                : "Couldn't load this subscription. Please try again."}
          </p>
          {notFound ? null : (
            <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
              Retry
            </Button>
          )}
        </div>
      </div>
    );
  }

  const { detail, plans } = data;

  const { organization, row, effective, usage, history, invoices, payments } = detail;
  const sub = row.subscription;
  const currentPlan = sub ? plans.find((plan) => plan.id === sub.plan.id) : null;

  return (
    <div className="flex flex-col gap-6">
      {isError ? (
        <div className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3">
          <p className="text-destructive text-sm" role="alert">
            {error instanceof Error
              ? error.message
              : "Couldn't refresh this subscription. Showing the last loaded data."}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
            Retry
          </Button>
        </div>
      ) : null}
      <div>
        <Link
          href="/admin/subscriptions"
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-sm"
        >
          <ArrowLeft className="size-4" /> All subscriptions
        </Link>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-300">
            <Building2 className="size-5" />
          </span>
          <div className="min-w-0">
            <span className="text-muted-foreground block text-[11px] font-semibold tracking-wider uppercase">
              Organization subscription
            </span>
            <h2 className="truncate text-xl font-semibold">{organization.name}</h2>
          </div>
          {sub ? (
            <span className="ml-auto flex flex-wrap gap-1.5">
              <Badge variant="info">
                {sub.plan.name} (v{sub.plan.version})
              </Badge>
              <Badge variant={sub.status === "ACTIVE" ? "success" : "warning"}>
                {STATUS_LABELS[sub.status] ?? sub.status}
              </Badge>
              <Badge variant="outline">{sub.billingInterval === "YEAR" ? "Yearly" : "Monthly"}</Badge>
              <Badge variant="muted">
                {sub.enforcementMode.charAt(0) + sub.enforcementMode.slice(1).toLowerCase()}{" "}
                enforcement
              </Badge>
            </span>
          ) : (
            <Badge variant="warning" className="ml-auto">
              No plan assigned
            </Badge>
          )}
        </div>
      </div>

      {sub ? (
        <section className="bg-card rounded-2xl border p-4 sm:p-5" aria-label="Subscription summary">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4 text-sm md:grid-cols-4">
            <div>
              <dt className="text-muted-foreground text-xs">Plan price</dt>
              <dd className="mt-0.5 font-medium">
                {currentPlan
                  ? `${formatNpr(
                      currentPlan.prices.find((p) => p.interval === sub.billingInterval)?.amount ??
                        0,
                    )} / ${sub.billingInterval === "YEAR" ? "year" : "month"}`
                  : "—"}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground text-xs">Paid period</dt>
              <dd className="mt-0.5 font-medium tabular-nums">
                {dateLabel(sub.currentPeriodStart) ?? "—"} →{" "}
                {dateLabel(sub.currentPeriodEnd) ?? "no expiry"}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground text-xs">Expiry</dt>
              <dd className="mt-0.5 font-medium tabular-nums">
                {(() => {
                  const days = daysUntil(sub.currentPeriodEnd);
                  if (!sub.currentPeriodEnd || days === null) return "No expiry date";
                  if (days > 1) return `${dateLabel(sub.currentPeriodEnd)} · ${days} days left`;
                  if (days === 1) return `${dateLabel(sub.currentPeriodEnd)} · 1 day left`;
                  if (days === 0) return `${dateLabel(sub.currentPeriodEnd)} · expires today`;
                  return `${dateLabel(sub.currentPeriodEnd)} · expired ${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} ago`;
                })()}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground text-xs">Grace period</dt>
              <dd className="mt-0.5 font-medium tabular-nums">
                {effective.subscription?.graceEndsAt
                  ? `Ends ${dateLabel(effective.subscription.graceEndsAt)}`
                  : "7 days after expiry"}
              </dd>
            </div>
          </dl>
          <p className="text-muted-foreground mt-4 border-t pt-3 text-xs">
            {sub.status === "PAST_DUE"
              ? `Past due: expiry has passed but the 7-day grace period keeps everything working until ${dateLabel(effective.subscription?.graceEndsAt ?? null) ?? "grace ends"}. After that the account goes read-only, then suspended, until renewed.`
              : sub.status === "READ_ONLY" || sub.status === "SUSPENDED"
                ? "Unpaid past the grace period: renew (Billing → renewal invoice, record payment) to restore full access."
                : "Paid duration sets the expiry date. After expiry there is a 7-day grace period (past due, still fully usable), then read-only, then suspended until renewed."}
          </p>
        </section>
      ) : null}

      <section className="bg-card rounded-2xl border p-4 sm:p-5" aria-label="Usage vs limits">
        <h3 className="text-sm font-semibold">Usage vs plan limits</h3>
        <div className="mt-3 grid gap-x-8 gap-y-2.5 md:grid-cols-2">
          {QUANTITY_KEYS.map((key) => {
            const used = usage.byKey[key] ?? 0;
            const limit = effective.values[key];
            const over = typeof limit === "number" && used > limit;
            const pct =
              typeof limit === "number" && limit > 0
                ? Math.min(100, Math.round((used / limit) * 100))
                : null;
            return (
              <div key={key}>
                <div className="flex items-baseline justify-between gap-2 text-sm">
                  <span className="text-muted-foreground">{ENTITLEMENT_REGISTRY[key].label}</span>
                  <span
                    className={
                      over ? "font-medium text-amber-600 dark:text-amber-400" : "font-medium"
                    }
                  >
                    {formatUsageValue(key, used)} / {formatLimit(key, limit)}
                    {effective.sources[key] !== "plan" ? (
                      <span className="text-muted-foreground ml-1.5 text-xs">
                        ({effective.sources[key] === "override" ? "override" : effective.sources[key]})
                      </span>
                    ) : null}
                  </span>
                </div>
                {pct !== null ? (
                  <div className="bg-muted mt-1 h-1.5 overflow-hidden rounded-full">
                    <div
                      className={over ? "h-full bg-amber-500" : "h-full bg-indigo-500"}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
        <div className="mt-4 flex flex-wrap gap-1.5">
          {FEATURE_KEYS.map((key) => (
            <Badge
              key={key}
              variant={effective.values[key] ? "info" : "muted"}
              title={ENTITLEMENT_REGISTRY[key].description}
            >
              {ENTITLEMENT_REGISTRY[key].label}
              {effective.values[key] ? "" : " — off"}
            </Badge>
          ))}
        </div>
      </section>

      <SubscriptionDetailManager
        row={{
          organization: row.organization,
          subscription: sub
            ? {
                id: sub.id,
                plan: sub.plan,
                status: sub.status,
                billingInterval: sub.billingInterval,
                enforcementMode: sub.enforcementMode,
                currentPeriodEnd: sub.currentPeriodEnd,
                currentPeriodEndLabel: dateLabel(sub.currentPeriodEnd),
                pendingPlanId: sub.pendingPlanId,
                pendingInterval: sub.pendingInterval,
              }
            : null,
          overrides: row.overrides.map((override) => ({
            id: override.id,
            workspaceId: override.workspaceId,
            key: override.key,
            value: override.value as number | boolean | null,
            reason: override.reason,
            expiresAtLabel: dateLabel(override.expiresAt),
          })),
        }}
        publishedPlans={plans
          .filter((plan) => plan.status === "PUBLISHED")
          .map((plan) => ({
            id: plan.id,
            code: plan.code,
            version: plan.version,
            name: plan.name,
            prices: plan.prices.map((price) => ({
              interval: price.interval,
              amount: price.amount,
            })),
          }))}
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="bg-card rounded-2xl border p-4 sm:p-5" aria-label="Recent invoices">
          <h3 className="text-sm font-semibold">Recent invoices</h3>
          {invoices.length === 0 ? (
            <p className="text-muted-foreground mt-2 text-sm">No invoices yet.</p>
          ) : (
            <ul className="mt-2 divide-y text-sm">
              {invoices.map((invoice) => (
                <li key={invoice.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <span className="font-mono text-xs">{invoice.number}</span>
                  <Badge variant={invoice.status === "PAID" ? "success" : "muted"}>
                    {invoice.status}
                  </Badge>
                  <span className="text-muted-foreground text-xs capitalize">{invoice.kind}</span>
                  <span className="ml-auto font-medium tabular-nums">
                    {formatNpr(invoice.total)}
                  </span>
                  <span className="text-muted-foreground w-full text-xs tabular-nums">
                    {invoice.paidAt
                      ? `Paid ${dateLabel(invoice.paidAt)}`
                      : invoice.dueAt
                        ? `Due ${dateLabel(invoice.dueAt)}`
                        : `Created ${dateLabel(invoice.createdAt)}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {payments.length > 0 ? (
            <>
              <h4 className="mt-4 text-sm font-semibold">Recent payments</h4>
              <ul className="mt-2 divide-y text-sm">
                {payments.map((payment) => (
                  <li key={payment.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                    <span className="font-medium tabular-nums">{formatNpr(payment.amount)}</span>
                    <span className="text-muted-foreground text-xs">
                      {payment.method.replace("MANUAL_", "").toLowerCase()}
                      {payment.invoice ? ` · ${payment.invoice.number}` : ""}
                      {payment.providerRef ? ` · ref ${payment.providerRef}` : ""}
                    </span>
                    <Badge variant={payment.status === "SUCCEEDED" ? "success" : "muted"}>
                      {payment.status}
                    </Badge>
                    <span className="text-muted-foreground ml-auto text-xs tabular-nums">
                      {dateLabel(payment.paidAt)}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </section>

        <section
          className="bg-card rounded-2xl border p-4 sm:p-5"
          aria-label="Subscription history"
        >
          <h3 className="text-sm font-semibold">Subscription history</h3>
          {history.length === 0 ? (
            <p className="text-muted-foreground mt-2 text-sm">No subscription rows yet.</p>
          ) : (
            <ul className="mt-2 divide-y text-sm">
              {history.map((entry) => (
                <li key={entry.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <span className="font-medium">
                    {entry.plan.name}{" "}
                    <span className="text-muted-foreground text-xs">v{entry.plan.version}</span>
                  </span>
                  <Badge variant={entry.status === "ACTIVE" ? "success" : "muted"}>
                    {STATUS_LABELS[entry.status] ?? entry.status}
                  </Badge>
                  <span className="text-muted-foreground ml-auto text-xs tabular-nums">
                    {dateLabel(entry.currentPeriodStart) ?? dateLabel(entry.createdAt)} →{" "}
                    {dateLabel(entry.currentPeriodEnd) ?? "—"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
