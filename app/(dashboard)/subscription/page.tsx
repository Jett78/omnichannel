import { redirect } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SubscriptionView } from "@/features/subscription/subscription-view";
import { getActiveWorkspace } from "@/lib/active-workspace";
import { getCurrentUser } from "@/lib/auth";
import { hasPermission } from "@/lib/permissions";
import { platformPlansService } from "@/services/platform-plans.service";
import { workspaceService } from "@/services/workspace.service";

/**
 * Customer Subscription page — current plan, usage and available
 * plans (moved out of Settings). OWNER/ADMIN only, same gate the
 * Settings Plan & Usage card had; agents/viewers get a restricted
 * state instead of plan details.
 */
export default async function SubscriptionPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/api/session-expired");

  const active = await getActiveWorkspace(user.id);
  if (!active) redirect("/onboarding");

  const members = await workspaceService.listMembers(user.id, active.id);
  const currentMember = members.find((m) => m.user.id === user.id);
  if (!currentMember) redirect("/onboarding");

  const canView = hasPermission(currentMember.role, "workspace.update");

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Subscription"
        description={`Plan, usage and available plans for ${active.name}'s organization.`}
      />
      {canView ? (
        <SubscriptionSection organizationId={active.organizationId} workspaceId={active.id} />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Restricted</CardTitle>
            <CardDescription>
              Subscription details are visible to workspace owners and admins only. Ask your
              workspace owner about the current plan.
            </CardDescription>
          </CardHeader>
          <CardContent className="text-muted-foreground text-sm">
            Your access to conversations and channels is not affected.
          </CardContent>
        </Card>
      )}
    </div>
  );
}

async function SubscriptionSection({
  organizationId,
  workspaceId,
}: {
  organizationId: string;
  workspaceId: string;
}) {
  const data = await platformPlansService
    .customerSubscription(organizationId, workspaceId)
    .catch(() => null);
  if (!data) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Subscription unavailable</CardTitle>
          <CardDescription>
            We could not load your subscription details right now. Refresh the page to try again.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }
  return (
    <SubscriptionView
      effective={data.effective}
      usage={data.usage}
      publicPlans={data.publicPlans}
      currentPrices={data.currentPrices}
      now={new Date()}
    />
  );
}
