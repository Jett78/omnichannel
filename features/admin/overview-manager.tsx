"use client";

import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { overviewOptions } from "@/features/admin/admin-queries";
import { AdminCardsSkeleton } from "@/features/admin/admin-skeletons";
import { GrowthChart, MessageTrendChart, ProviderDonut } from "@/features/admin/overview-charts";
import { formatNpr } from "@/features/admin/plan-format";
import type { PlatformAnalytics } from "@/services/platform-analytics.service";

interface AdminOverviewData {
  userCount: number;
  platformAdminCount: number;
  workspaceCount: number;
  channelCount: number;
  connectedChannelCount: number;
  conversationCount: number;
  openConversationCount: number;
  messageCount: number;
  recentAudit: Array<{
    id: string;
    action: string;
    actorEmail: string;
    targetType: string | null;
    targetId: string | null;
    /** ISO date string from /api/admin/overview. */
    createdAt: string;
  }>;
  analytics: PlatformAnalytics;
}

/** Chart-sized placeholders matching the two chart rows below. */
function OverviewChartSkeletons() {
  return (
    <>
      {[0, 1].map((row) => (
        <div key={row} className="grid gap-4 xl:grid-cols-2" aria-hidden="true">
          {[0, 1].map((col) => (
            <div key={col} className="bg-card min-w-0 rounded-2xl border p-4 sm:p-5">
              <Skeleton className="h-5 w-40" />
              <Skeleton className="mt-2 h-4 w-64 max-w-full" />
              <Skeleton className="mt-4 h-64 w-full" />
            </div>
          ))}
        </div>
      ))}
    </>
  );
}

/**
 * Superadmin overview: real platform-wide counts plus analytics
 * (message volume, channel share, growth, business snapshot, top
 * organizations) aggregated across every customer — the platform
 * analog of the customer /dashboard. No sample data anywhere.
 * Data comes from GET /api/admin/overview via React Query, so
 * revisiting the page renders from cache while it refetches.
 */
export function OverviewManager() {
  const { data, isPending, isError, error, refetch } =
    useQuery(overviewOptions<AdminOverviewData>());

  if (isPending) {
    return (
      <>
        <AdminCardsSkeleton />
        <OverviewChartSkeletons />
      </>
    );
  }

  if (!data) {
    return (
      <div className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3">
        <p className="text-destructive text-sm" role="alert">
          {error instanceof Error ? error.message : "Couldn't load the overview. Please try again."}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
          Retry
        </Button>
      </div>
    );
  }

  const {
    userCount,
    platformAdminCount,
    workspaceCount,
    channelCount,
    connectedChannelCount,
    conversationCount,
    openConversationCount,
    messageCount,
    recentAudit,
    analytics,
  } = data;

  const stats = [
    {
      label: "Users",
      value: userCount,
      hint: `${platformAdminCount} platform admin${platformAdminCount === 1 ? "" : "s"}`,
    },
    { label: "Workspaces", value: workspaceCount, hint: "Customer workspaces" },
    {
      label: "Channels",
      value: channelCount,
      hint: `${connectedChannelCount} connected`,
    },
    {
      label: "Conversations",
      value: conversationCount,
      hint: `${openConversationCount} open`,
    },
    { label: "Messages", value: messageCount, hint: "All time, all channels" },
  ];

  const a = analytics.attention;
  const attention: Array<{ text: string; href: string; cta: string }> = [];
  if (a.errorChannels > 0) {
    attention.push({
      text: `${a.errorChannels} channel${a.errorChannels === 1 ? " is" : "s are"} in ERROR status`,
      href: "/admin/workspaces",
      cta: "Open Workspaces",
    });
  }
  if (a.pastDue > 0) {
    attention.push({
      text: `${a.pastDue} subscription${a.pastDue === 1 ? " is" : "s are"} past due`,
      href: "/admin/subscriptions",
      cta: "Open Subscriptions",
    });
  }
  if (a.readOnly > 0) {
    attention.push({
      text: `${a.readOnly} subscription${a.readOnly === 1 ? " is" : "s are"} read-only`,
      href: "/admin/subscriptions",
      cta: "Open Subscriptions",
    });
  }
  if (a.suspended > 0) {
    attention.push({
      text: `${a.suspended} subscription${a.suspended === 1 ? " is" : "s are"} suspended`,
      href: "/admin/subscriptions",
      cta: "Open Subscriptions",
    });
  }
  if (a.pendingBillingRequests > 0) {
    attention.push({
      text: `${a.pendingBillingRequests} upgrade request${a.pendingBillingRequests === 1 ? "" : "s"} waiting for review`,
      href: "/admin/billing",
      cta: "Open Billing",
    });
  }
  if (a.overdueInvoices > 0) {
    attention.push({
      text: `${a.overdueInvoices} open invoice${a.overdueInvoices === 1 ? " is" : "s are"} overdue`,
      href: "/admin/billing",
      cta: "Open Billing",
    });
  }
  if (a.invitationsExpiringSoon > 0) {
    attention.push({
      text: `${a.invitationsExpiringSoon} pending invitation${a.invitationsExpiringSoon === 1 ? "" : "s"} expire within 48 hours`,
      href: "/admin/workspaces",
      cta: "Open Workspaces",
    });
  }

  const businessStats = [
    {
      label: "Revenue collected",
      value: formatNpr(analytics.revenueAllTime),
      hint: `${formatNpr(analytics.revenueThisMonth)} this month`,
    },
    {
      label: "Open invoices",
      value: formatNpr(analytics.openInvoicesTotal),
      hint: `${analytics.openInvoicesCount} unpaid invoice${analytics.openInvoicesCount === 1 ? "" : "s"}`,
    },
    {
      label: "AI actions this month",
      value: analytics.aiActionsThisMonth.toLocaleString("en-US"),
      hint:
        analytics.aiTokensThisMonth > 0
          ? `${analytics.aiTokensThisMonth.toLocaleString("en-US")} tokens`
          : "No token usage recorded",
    },
    {
      label: "Messages · 14 days",
      value: analytics.messagesLast14Days.toLocaleString("en-US"),
      hint: "Incoming + outgoing, all channels",
    },
  ];

  const statusLabel: Record<string, string> = {
    TRIALING: "Trialing",
    ACTIVE: "Active",
    PAST_DUE: "Past due",
    READ_ONLY: "Read-only",
    SUSPENDED: "Suspended",
  };

  return (
    <>
      {isError ? (
        <div className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3">
          <p className="text-destructive text-sm" role="alert">
            {error instanceof Error
              ? error.message
              : "Couldn't refresh the overview. Showing the last loaded data."}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
            Retry
          </Button>
        </div>
      ) : null}

      {attention.length > 0 ? (
        <section className="flex flex-col gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-500/25 dark:bg-amber-500/10">
          <p className="flex items-center gap-2 text-sm font-semibold text-amber-800 dark:text-amber-300">
            <TriangleAlert className="size-4" /> Needs your attention
          </p>
          <ul className="flex flex-col gap-1.5">
            {attention.map((item) => (
              <li
                key={item.text}
                className="flex flex-wrap items-center justify-between gap-2 text-sm text-amber-900 dark:text-amber-200"
              >
                <span>{item.text}</span>
                <Link href={item.href} className="font-medium underline underline-offset-4">
                  {item.cta}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section
        className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5"
        aria-label="Platform totals"
      >
        {stats.map((stat) => (
          <div key={stat.label} className="bg-card rounded-2xl border p-4">
            <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
              {stat.label}
            </p>
            <p className="mt-1.5 text-2xl font-bold tracking-tight tabular-nums">
              {stat.value.toLocaleString("en-US")}
            </p>
            <p className="text-muted-foreground mt-0.5 text-xs">{stat.hint}</p>
          </div>
        ))}
      </section>

      <section className="grid grid-cols-2 gap-3 xl:grid-cols-4" aria-label="Business snapshot">
        {businessStats.map((stat) => (
          <div key={stat.label} className="bg-card rounded-2xl border p-4">
            <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
              {stat.label}
            </p>
            <p className="mt-1.5 text-2xl font-bold tracking-tight tabular-nums">{stat.value}</p>
            <p className="text-muted-foreground mt-0.5 text-xs">{stat.hint}</p>
          </div>
        ))}
      </section>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader>
            <div>
              <CardTitle>Message volume</CardTitle>
              <CardDescription>
                Incoming and outgoing messages per day · last 14 days (Asia/Kathmandu)
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            {analytics.messagesLast14Days === 0 ? (
              <p className="text-muted-foreground py-8 text-center text-sm">
                No messages in the last 14 days.
              </p>
            ) : (
              <MessageTrendChart data={analytics.messageTrend} />
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader>
            <div>
              <CardTitle>Conversations by channel</CardTitle>
              <CardDescription>
                Share of conversations started in the last 30 days, by provider
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <ProviderDonut data={analytics.conversationsByProvider} />
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader>
            <div>
              <CardTitle>Growth</CardTitle>
              <CardDescription>
                New organizations, workspaces and users per week · last 8 weeks
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <GrowthChart data={analytics.growth} />
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader>
            <div>
              <CardTitle>Top organizations</CardTitle>
              <CardDescription>By message volume · last 30 days</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            {analytics.topOrganizations.length === 0 ? (
              <p className="text-muted-foreground py-8 text-center text-sm">
                No messages in the last 30 days.
              </p>
            ) : (
              <ul className="divide-y">
                {analytics.topOrganizations.map((org, index) => (
                  <li key={org.organizationId} className="flex items-center gap-3 py-2.5">
                    <span className="text-muted-foreground w-5 shrink-0 text-sm tabular-nums">
                      {index + 1}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{org.name}</span>
                    {org.planName ? (
                      <Badge variant="secondary" className="shrink-0">
                        {org.planName}
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="shrink-0">
                        No plan
                      </Badge>
                    )}
                    <span className="shrink-0 text-sm tabular-nums">
                      {org.messages.toLocaleString("en-US")}{" "}
                      <span className="text-muted-foreground text-xs">messages</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader>
            <div>
              <CardTitle>Organizations by plan</CardTitle>
              <CardDescription>Current subscription plan per organization</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            {analytics.organizationsByPlan.length === 0 &&
            analytics.organizationsWithoutPlan === 0 ? (
              <p className="text-muted-foreground py-8 text-center text-sm">
                No organizations yet.
              </p>
            ) : (
              <ul className="divide-y">
                {analytics.organizationsByPlan.map((entry) => (
                  <li
                    key={entry.planName}
                    className="flex items-center justify-between gap-3 py-2.5 text-sm"
                  >
                    <span className="min-w-0 truncate font-medium">{entry.planName}</span>
                    <span className="tabular-nums">
                      {entry.organizations.toLocaleString("en-US")}
                    </span>
                  </li>
                ))}
                {analytics.organizationsWithoutPlan > 0 ? (
                  <li className="flex items-center justify-between gap-3 py-2.5 text-sm">
                    <span className="text-muted-foreground min-w-0 truncate">No plan assigned</span>
                    <span className="tabular-nums">
                      {analytics.organizationsWithoutPlan.toLocaleString("en-US")}
                    </span>
                  </li>
                ) : null}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader>
            <div>
              <CardTitle>Subscriptions by status</CardTitle>
              <CardDescription>Current subscription status per organization</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            {analytics.subscriptionsByStatus.length === 0 ? (
              <p className="text-muted-foreground py-8 text-center text-sm">
                No subscriptions yet.
              </p>
            ) : (
              <ul className="divide-y">
                {analytics.subscriptionsByStatus.map((entry) => (
                  <li
                    key={entry.status}
                    className="flex items-center justify-between gap-3 py-2.5 text-sm"
                  >
                    <span className="flex min-w-0 items-center gap-2 font-medium">
                      <span
                        className={
                          entry.status === "ACTIVE"
                            ? "size-2 shrink-0 rounded-full bg-emerald-500"
                            : entry.status === "TRIALING"
                              ? "size-2 shrink-0 rounded-full bg-sky-500"
                              : "size-2 shrink-0 rounded-full bg-amber-500"
                        }
                      />
                      {statusLabel[entry.status] ?? entry.status}
                    </span>
                    <span className="tabular-nums">{entry.count.toLocaleString("en-US")}</span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <section className="bg-card rounded-2xl border" aria-label="Recent platform activity">
        <div className="border-b px-4 py-3 sm:px-5">
          <h3 className="text-sm font-semibold">Recent platform activity</h3>
          <p className="text-muted-foreground text-xs">
            Superadmin actions recorded in the platform audit log.
          </p>
        </div>
        {recentAudit.length === 0 ? (
          <p className="text-muted-foreground px-4 py-8 text-center text-sm sm:px-5">
            No platform actions recorded yet. Granting or revoking a platform admin will appear
            here.
          </p>
        ) : (
          <ul className="divide-y">
            {recentAudit.map((entry) => (
              <li
                key={entry.id}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-3 sm:px-5"
              >
                <span className="bg-muted rounded-md px-1.5 py-0.5 font-mono text-xs">
                  {entry.action}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm">
                  {entry.actorEmail}
                  {entry.targetType ? (
                    <span className="text-muted-foreground">
                      {" "}
                      → {entry.targetType}
                      {entry.targetId ? ` ${entry.targetId}` : ""}
                    </span>
                  ) : null}
                </span>
                <time className="text-muted-foreground shrink-0 text-xs tabular-nums">
                  {new Date(entry.createdAt).toLocaleString("en-GB", {
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </time>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
