import { Check, Minus } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  formatLimit,
  formatNpr,
  formatUsageValue,
  subscriptionStatusBadgeVariant,
  subscriptionStatusLabel,
} from "@/features/admin/plan-format";
import { UsageLimitBar } from "@/features/usage-limit-bar";
import type { EffectiveEntitlements, OrganizationUsage } from "@/lib/entitlements";
import { ENTITLEMENT_REGISTRY, FEATURE_KEYS, QUANTITY_KEYS } from "@/lib/entitlements-registry";
import type { platformPlansService } from "@/services/platform-plans.service";

type CustomerSubscription = Awaited<ReturnType<typeof platformPlansService.customerSubscription>>;
type PublicPlan = CustomerSubscription["publicPlans"][number];
type PlanPrice = CustomerSubscription["currentPrices"][number];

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

function priceLabel(price: PlanPrice | undefined): string | null {
  if (!price) return null;
  const amount = price.amount === 0 ? "Free" : formatNpr(price.amount);
  return `${amount} / ${price.interval === "YEAR" ? "year" : "month"}`;
}

/**
 * Customer Subscription page (OWNER/ADMIN only): current plan and
 * status, usage against limits, and the other public plans. Plan
 * changes and renewals are manual through Nepal Tech — there is no
 * self-serve checkout, so other plans carry contact copy, never a
 * dead upgrade button.
 */
export function SubscriptionView({
  effective,
  usage,
  publicPlans,
  currentPrices,
  now,
}: {
  effective: EffectiveEntitlements;
  usage: OrganizationUsage;
  publicPlans: PublicPlan[];
  currentPrices: PlanPrice[];
  /** Render instant from the server page (days-left math). */
  now: Date;
}) {
  const subscription = effective.subscription;
  const expiry = subscription?.currentPeriodEnd ?? null;
  const start = subscription?.currentPeriodStart ?? null;
  const daysLeft = expiry
    ? Math.ceil((expiry.getTime() - now.getTime()) / (24 * 60 * 60 * 1000))
    : null;
  const currentPrice = subscription
    ? currentPrices.find((p) => p.interval === subscription.billingInterval)
    : undefined;
  const statusWarning =
    subscription?.status === "PAST_DUE"
      ? `Your plan has expired — you are in the 7-day grace period${subscription.graceEndsAt ? ` until ${dateLabel(subscription.graceEndsAt)}` : ""}. Everything keeps working during grace; contact Nepal Tech to renew before access becomes read-only.`
      : subscription?.status === "READ_ONLY"
        ? "Your plan has expired and the workspace is read-only. Incoming messages are still saved; renew to reply again."
        : subscription?.status === "SUSPENDED"
          ? "Your plan is suspended. Your data is safe — contact Nepal Tech to renew and restore access."
          : null;

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>Current subscription</CardTitle>
            {effective.plan ? (
              <Badge variant="info">{effective.plan.name} plan</Badge>
            ) : (
              <Badge variant="warning">No plan assigned</Badge>
            )}
            {subscription ? (
              <Badge variant={subscriptionStatusBadgeVariant(subscription.status)}>
                {subscriptionStatusLabel(subscription.status)}
              </Badge>
            ) : null}
          </div>
          <CardDescription>
            {effective.plan
              ? "Your organization's plan, billing period and expiry. Contact Nepal Tech to change plan or renew."
              : "No plan is assigned to your organization yet. Contact Nepal Tech to activate one of the plans below."}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {statusWarning ? (
            <p
              className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300"
              role="alert"
            >
              {statusWarning}
            </p>
          ) : null}
          {subscription && effective.plan ? (
            <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-muted-foreground">Plan</dt>
                <dd className="font-medium">{effective.plan.name}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Price</dt>
                <dd className="font-medium">
                  {priceLabel(currentPrice) ??
                    (subscription.billingInterval === "YEAR" ? "Yearly plan" : "Monthly plan")}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Current period</dt>
                <dd className="font-medium">
                  {start ? dateLabel(start) : "—"}
                  {expiry ? ` – ${dateLabel(expiry)}` : ""}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Expiry</dt>
                <dd className="font-medium">
                  {expiry
                    ? daysLeft !== null && daysLeft < 0
                      ? `Expired ${dateLabel(expiry)}`
                      : `${dateLabel(expiry)}${daysLeft !== null ? ` (${daysLeft} day${daysLeft === 1 ? "" : "s"} left)` : ""}`
                    : "No expiry date"}
                </dd>
              </div>
            </dl>
          ) : (
            <p className="text-muted-foreground text-sm">
              Until a plan is assigned, default limits apply and nothing is blocked.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Usage</CardTitle>
          <CardDescription>
            Usage across all workspaces in your organization against your plan limits.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="grid gap-x-8 gap-y-3 md:grid-cols-2">
            {QUANTITY_KEYS.map((key) => {
              const limit = effective.values[key];
              const used = usage.byKey[key];
              return (
                <div key={key}>
                  <div className="flex items-baseline justify-between gap-2 text-sm">
                    <span className="text-muted-foreground">{ENTITLEMENT_REGISTRY[key].label}</span>
                    <span className="font-medium">
                      {typeof used === "number" ? formatUsageValue(key, used) : "—"} /{" "}
                      {formatLimit(key, limit)}
                    </span>
                  </div>
                  <UsageLimitBar label={ENTITLEMENT_REGISTRY[key].label} used={used} limit={limit} />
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
        </CardContent>
      </Card>

      <section aria-label="Available plans" className="flex flex-col gap-4">
        <div>
          <h2 className="text-lg font-semibold">Plans</h2>
          <p className="text-muted-foreground text-sm">
            To switch plans or renew, contact Nepal Tech — changes are applied to your
            organization directly.
          </p>
        </div>
        {publicPlans.length === 0 ? (
          <Card>
            <CardContent className="text-muted-foreground py-6 text-sm">
              No public plans are available right now. Contact Nepal Tech for pricing.
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {publicPlans.map((plan) => {
              const isCurrent = effective.plan?.id === plan.id;
              const year = plan.prices.find((p) => p.interval === "YEAR");
              const month = plan.prices.find((p) => p.interval === "MONTH");
              return (
                <Card key={plan.id} className={isCurrent ? "border-primary/60" : undefined}>
                  <CardHeader>
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle>{plan.name}</CardTitle>
                      {isCurrent ? <Badge variant="success">Current plan</Badge> : null}
                    </div>
                    {plan.description ? (
                      <CardDescription>{plan.description}</CardDescription>
                    ) : null}
                    <div className="flex flex-col gap-0.5 pt-1">
                      {year ? (
                        <p className="text-sm">
                          <span className="text-xl font-semibold">
                            {year.amount === 0 ? "Free" : formatNpr(year.amount)}
                          </span>{" "}
                          / year
                          {year.compareAtAmount !== null && year.compareAtAmount > year.amount ? (
                            <span className="text-muted-foreground ml-2 line-through">
                              {formatNpr(year.compareAtAmount)}
                            </span>
                          ) : null}
                        </p>
                      ) : null}
                      {month ? (
                        <p className="text-muted-foreground text-sm">
                          or {month.amount === 0 ? "Free" : formatNpr(month.amount)} / month
                          {month.compareAtAmount !== null &&
                          month.compareAtAmount > month.amount ? (
                            <span className="ml-2 line-through">
                              {formatNpr(month.compareAtAmount)}
                            </span>
                          ) : null}
                        </p>
                      ) : null}
                    </div>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-4">
                    <ul className="flex flex-col gap-1.5 text-sm">
                      {QUANTITY_KEYS.map((key) => (
                        <li key={key} className="flex items-baseline justify-between gap-2">
                          <span className="text-muted-foreground">
                            {ENTITLEMENT_REGISTRY[key].label}
                          </span>
                          <span className="font-medium">
                            {formatLimit(key, plan.entitlements[key] ?? null)}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <ul className="flex flex-col gap-1.5 border-t pt-3 text-sm">
                      {FEATURE_KEYS.map((key) => {
                        const included = plan.entitlements[key] === true;
                        return (
                          <li
                            key={key}
                            className={
                              included
                                ? "flex items-center gap-2"
                                : "text-muted-foreground flex items-center gap-2"
                            }
                          >
                            {included ? (
                              <Check className="text-primary size-4 shrink-0" aria-hidden />
                            ) : (
                              <Minus className="size-4 shrink-0" aria-hidden />
                            )}
                            {ENTITLEMENT_REGISTRY[key].label}
                            {included ? "" : " — not included"}
                          </li>
                        );
                      })}
                    </ul>
                    <p className="text-muted-foreground border-t pt-3 text-sm">
                      {isCurrent
                        ? "This is your current plan. Contact Nepal Tech to renew."
                        : "Contact Nepal Tech to switch to this plan."}
                    </p>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
