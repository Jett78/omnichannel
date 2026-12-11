import { ArrowLeft, Building2 } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";

import { Badge } from "@/components/ui/badge";
import { formatLimit, formatNpr, formatUsageValue } from "@/features/admin/plan-format";
import { SubscriptionDetailManager } from "@/features/admin/subscriptions-manager";
import { ENTITLEMENT_REGISTRY, FEATURE_KEYS, QUANTITY_KEYS } from "@/lib/entitlements-registry";
import { requirePlatformAdminPage } from "@/lib/platform-admin";
import { platformPlansService } from "@/services/platform-plans.service";

function dateLabel(date: Date | null): string | null {
  return date
    ? date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })
    : null;
}

/**
 * Subscription detail: everything for one organization — plan,
 * lifecycle dates, usage vs limits, actions (assign/change, status,
 * enforcement, add-ons, billing, overrides), history, invoices.
 */
export default async function AdminSubscriptionDetailPage({
  params,
}: {
  params: Promise<{ organizationId: string }>;
}) {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();
  const { organizationId } = await params;

  const [detail, plans] = await Promise.all([
    platformPlansService.subscriptionDetail(organizationId),
    platformPlansService.listPlans(),
  ]);
  if (!detail || !detail.row) notFound();

  const { organization, row, effective, usage, history, invoices, payments } = detail;
  const sub = row.subscription;
  const currentPlan = sub ? plans.find((plan) => plan.id === sub.plan.id) : null;

  return (
    <div className="flex flex-col gap-6">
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
                {sub.plan.name} ({sub.plan.code} v{sub.plan.version})
              </Badge>
              <Badge variant={sub.status === "ACTIVE" ? "success" : "warning"}>{sub.status}</Badge>
              <Badge variant="muted">{sub.enforcementMode}</Badge>
            </span>
          ) : (
            <Badge variant="warning" className="ml-auto">
              No plan assigned
            </Badge>
          )}
        </div>
      </div>

      {sub ? (
        <section className="bg-card rounded-2xl border p-4 sm:p-5" aria-label="Subscription facts">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm md:grid-cols-4">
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
              <dt className="text-muted-foreground text-xs">Period</dt>
              <dd className="mt-0.5 font-medium tabular-nums">
                {dateLabel(sub.currentPeriodStart) ?? "—"} →{" "}
                {dateLabel(sub.currentPeriodEnd) ?? "—"}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground text-xs">Trial ends</dt>
              <dd className="mt-0.5 font-medium tabular-nums">
                {dateLabel(sub.trialEndsAt) ?? "—"}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground text-xs">Grace ends</dt>
              <dd className="mt-0.5 font-medium tabular-nums">
                {dateLabel(effective.subscription?.graceEndsAt ?? null) ?? "—"}
              </dd>
            </div>
          </dl>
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
                        ({effective.sources[key]})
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
                currentPeriodEndLabel: dateLabel(sub.currentPeriodEnd),
                trialEndsAtLabel: dateLabel(sub.trialEndsAt),
                pendingPlanId: sub.pendingPlanId,
                pendingInterval: sub.pendingInterval,
                addons: sub.addons,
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
            trialDays: plan.trialDays,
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
                    <span className="text-muted-foreground text-xs">
                      {entry.plan.code} v{entry.plan.version}
                    </span>
                  </span>
                  <Badge variant={entry.status === "ACTIVE" ? "success" : "muted"}>
                    {entry.status}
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
