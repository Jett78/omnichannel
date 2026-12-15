import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatLimit, formatUsageValue } from "@/features/admin/plan-format";
import type { EffectiveEntitlements, OrganizationUsage } from "@/lib/entitlements";
import { ENTITLEMENT_REGISTRY, FEATURE_KEYS, QUANTITY_KEYS } from "@/lib/entitlements-registry";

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
 * Settings → Plan & Usage (OWNER/ADMIN only — plan info is not for
 * agents). Shows the organization's plan, status, expiry date with
 * days remaining, and real usage against its limits. Plan changes
 * and renewals go through Nepal Tech.
 */
export function PlanUsage({
  effective,
  usage,
  now,
}: {
  effective: EffectiveEntitlements;
  usage: OrganizationUsage;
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
      ? "Your plan has expired — you are in the 7-day grace period. Contact Nepal Tech to renew before access becomes read-only."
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
                {subscription.billingInterval === "YEAR" ? "Yearly plan" : "Monthly plan"}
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
          Contact Nepal Tech to change plan or renew.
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
                  <span className="text-muted-foreground">{ENTITLEMENT_REGISTRY[key].label}</span>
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
      </CardContent>
    </Card>
  );
}
