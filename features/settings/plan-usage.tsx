import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatLimit, formatUsageValue } from "@/features/admin/plan-format";
import type { EffectiveEntitlements, OrganizationUsage } from "@/lib/entitlements";
import {
  ENTITLEMENT_REGISTRY,
  FEATURE_KEYS,
  QUANTITY_KEYS,
} from "@/lib/entitlements-registry";

function dateLabel(date: Date | null): string | null {
  return date
    ? date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })
    : null;
}

/**
 * Settings → Plan & Usage (Phase C shadow display, OWNER/ADMIN only).
 * Shows the organization's plan and real usage against its limits.
 * Nothing is blocked in shadow mode; upgrades go through Nepal Tech.
 */
export function PlanUsage({
  effective,
  usage,
}: {
  effective: EffectiveEntitlements;
  usage: OrganizationUsage;
}) {
  const subscription = effective.subscription;
  const renewalLabel = subscription
    ? subscription.status === "TRIALING" && subscription.trialEndsAt
      ? `Trial ends ${dateLabel(subscription.trialEndsAt)}`
      : subscription.currentPeriodEnd
        ? `Renews ${dateLabel(subscription.currentPeriodEnd)}`
        : null
    : null;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>Plan &amp; usage</CardTitle>
          {effective.plan ? (
            <Badge variant="info">{effective.plan.name} plan</Badge>
          ) : (
            <Badge variant="warning">No plan assigned</Badge>
          )}
          {subscription ? (
            <Badge variant={subscription.status === "ACTIVE" ? "success" : "warning"}>
              {subscription.status}
            </Badge>
          ) : null}
        </div>
        <CardDescription>
          {effective.plan
            ? `${renewalLabel ? `${renewalLabel}. ` : ""}Usage across all workspaces in your organization.`
            : "Your organization does not have a plan assigned yet — contact Nepal Tech."}{" "}
          To upgrade or add seats/channels, contact Nepal Tech.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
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
      </CardContent>
    </Card>
  );
}
