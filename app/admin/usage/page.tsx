import { connection } from "next/server";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatLimit, formatUsageValue } from "@/features/admin/plan-format";
import {
  ENTITLEMENT_REGISTRY,
  FEATURE_KEYS,
  QUANTITY_KEYS,
} from "@/lib/entitlements-registry";
import { requirePlatformAdminPage } from "@/lib/platform-admin";
import { platformPlansService } from "@/services/platform-plans.service";

/**
 * Usage (Phase C shadow report): per organization, current usage vs
 * plan limits. Over-limit is highlighted for plan tuning — nothing
 * is blocked until Phase D enforcement.
 */
export default async function AdminUsagePage() {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();

  const rows = await platformPlansService.usageReport();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Usage"
        description="Shadow report: real usage against plan limits for every organization. Over-limit rows are highlighted so limits can be tuned before Phase D enforcement — nothing is blocked yet."
      />

      {rows.length === 0 ? (
        <Card>
          <CardContent className="text-muted-foreground py-8 text-center text-sm">
            No organizations yet. Create one on the Organizations page.
          </CardContent>
        </Card>
      ) : null}

      {rows.map(({ organization, effective, usage }) => (
        <Card key={organization.id}>
          <CardHeader>
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle>{organization.name}</CardTitle>
              {effective.plan ? (
                <Badge variant="info">
                  {effective.plan.name} ({effective.plan.code} v{effective.plan.version})
                </Badge>
              ) : (
                <Badge variant="warning">No plan assigned</Badge>
              )}
              {effective.subscription ? (
                <>
                  <Badge
                    variant={effective.subscription.status === "ACTIVE" ? "success" : "warning"}
                  >
                    {effective.subscription.status}
                  </Badge>
                  <Badge variant="muted">{effective.subscription.enforcementMode}</Badge>
                </>
              ) : null}
            </div>
            <CardDescription>
              {usage.seatsWithPending} seat{usage.seatsWithPending === 1 ? "" : "s"} in use
              {usage.pendingInvitations > 0
                ? ` (${usage.seats} members + ${usage.pendingInvitations} pending invitation${usage.pendingInvitations === 1 ? "" : "s"})`
                : ""}{" "}
              · {usage.channelsCounted} channels counted ({usage.channelsConnected} connected) ·{" "}
              {usage.workspaces} workspace{usage.workspaces === 1 ? "" : "s"}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="grid gap-x-8 gap-y-3 md:grid-cols-2">
              {QUANTITY_KEYS.map((key) => {
                const limit = effective.values[key];
                const used = usage.byKey[key];
                const over =
                  typeof limit === "number" && typeof used === "number" && used > limit;
                const percent =
                  typeof limit === "number" && limit > 0 && typeof used === "number"
                    ? Math.min(100, Math.round((used / limit) * 100))
                    : null;
                return (
                  <div key={key}>
                    <div className="flex items-baseline justify-between gap-2 text-sm">
                      <span className="text-muted-foreground">
                        {ENTITLEMENT_REGISTRY[key].label}
                        {effective.sources[key] === "override" ? (
                          <Badge variant="outline" className="ml-2">
                            override
                          </Badge>
                        ) : effective.sources[key] === "addon" ? (
                          <Badge variant="outline" className="ml-2">
                            +add-on
                          </Badge>
                        ) : null}
                      </span>
                      <span className={over ? "text-destructive font-semibold" : "font-medium"}>
                        {typeof used === "number" ? formatUsageValue(key, used) : "—"} /{" "}
                        {formatLimit(key, limit)}
                        {over ? " — over limit" : ""}
                      </span>
                    </div>
                    {percent !== null ? (
                      <div className="bg-muted mt-1.5 h-1.5 overflow-hidden rounded-full">
                        <div
                          className={
                            over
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
                  {effective.values[key] ? "" : " — off"}
                </Badge>
              ))}
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
