"use client";

import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  Building2,
  CircleAlert,
  CreditCard,
  ScrollText,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { overviewOptions } from "@/features/admin/admin-queries";
import { actionLabel } from "@/features/admin/audit-manager";
import {
  ChartEmptyState,
  GrowthChart,
  MessageTrendChart,
  ProviderDonut,
} from "@/features/admin/overview-charts";
import { cn } from "@/lib/utils";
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

/** Shared card rhythm for this page: bordered, rounded-xl, p-5. */
const CARD_CLASS = "min-w-0 gap-0 rounded-xl py-0";
const CARD_HEADER_CLASS = "gap-1 px-5 pt-5 pb-4";
const CARD_TITLE_CLASS = "text-sm font-semibold tracking-tight";
const CARD_DESCRIPTION_CLASS = "text-xs";
const CARD_CONTENT_CLASS = "px-5 pb-5";
const KPI_GRID_CLASS =
  "grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5 [&>*:last-child]:col-span-2 sm:[&>*:last-child]:col-span-1";

function SectionCard({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <Card className={CARD_CLASS}>
      <CardHeader className={CARD_HEADER_CLASS}>
        <CardTitle className={CARD_TITLE_CLASS}>{title}</CardTitle>
        <CardDescription className={CARD_DESCRIPTION_CLASS}>{description}</CardDescription>
      </CardHeader>
      <CardContent className={CARD_CONTENT_CLASS}>{children}</CardContent>
    </Card>
  );
}

/** Placeholders shaped like the loaded page: 5 KPIs, the business
 * strip, then two chart rows — no layout jump when data lands. */
function OverviewSkeleton() {
  return (
    <div
      className="flex flex-col gap-6"
      role="status"
      aria-label="Loading overview"
      aria-busy="true"
    >
      <section className={KPI_GRID_CLASS} aria-hidden="true">
        {Array.from({ length: 5 }, (_, index) => (
          <div key={index} className="bg-card min-w-0 rounded-xl border p-5">
            <Skeleton className="h-3 w-20 max-w-full" />
            <Skeleton className="mt-2.5 h-8 w-16" />
            <Skeleton className="mt-2 h-3 w-28 max-w-full" />
          </div>
        ))}
      </section>
      <div className="bg-card rounded-xl border p-5" aria-hidden="true">
        <Skeleton className="h-3 w-32" />
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      </div>
      {[0, 1].map((row) => (
        <div key={row} className="grid gap-4 xl:grid-cols-2" aria-hidden="true">
          {[0, 1].map((col) => (
            <div key={col} className="bg-card min-w-0 rounded-xl border p-5">
              <Skeleton className="h-4 w-40 max-w-full" />
              <Skeleton className="mt-2 h-3 w-64 max-w-full" />
              <Skeleton className="mt-5 h-64 w-full" />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function ErrorBanner({
  message,
  retrying,
  onRetry,
}: {
  message: string;
  retrying: boolean;
  onRetry: () => void;
}) {
  return (
    <div className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3">
      <CircleAlert className="text-destructive size-4 shrink-0" aria-hidden="true" />
      <p className="text-destructive min-w-0 flex-1 text-sm" role="alert">
        {message}
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={retrying}
        onClick={onRetry}
        className="shrink-0"
      >
        {retrying ? "Retrying…" : "Retry"}
      </Button>
    </div>
  );
}

function shareLabel(part: number, total: number) {
  if (total <= 0) return "0%";
  const share = (part / total) * 100;
  return share > 0 && share < 1 ? "<1%" : `${Math.round(share)}%`;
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
  const { data, isPending, isError, isFetching, error, refetch } =
    useQuery(overviewOptions<AdminOverviewData>());

  if (isPending) return <OverviewSkeleton />;

  if (!data) {
    return (
      <ErrorBanner
        message={
          error instanceof Error ? error.message : "Couldn't load the overview. Please try again."
        }
        retrying={isFetching}
        onRetry={() => void refetch()}
      />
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
  if (a.invitationsExpiringSoon > 0) {
    attention.push({
      text: `${a.invitationsExpiringSoon} pending invitation${a.invitationsExpiringSoon === 1 ? "" : "s"} expire within 48 hours`,
      href: "/admin/workspaces",
      cta: "Open Workspaces",
    });
  }

  const businessStats = [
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

  const statusMeta: Record<string, { label: string; dotClass: string }> = {
    ACTIVE: { label: "Active", dotClass: "bg-emerald-500" },
    PAST_DUE: { label: "Past due", dotClass: "bg-amber-500" },
    READ_ONLY: { label: "Read-only", dotClass: "bg-orange-500" },
    SUSPENDED: { label: "Suspended", dotClass: "bg-destructive" },
  };
  const subscriptionTotal = analytics.subscriptionsByStatus.reduce(
    (sum, entry) => sum + entry.count,
    0,
  );
  const planTotal =
    analytics.organizationsByPlan.reduce((sum, entry) => sum + entry.organizations, 0) +
    analytics.organizationsWithoutPlan;
  const topOrgMax = analytics.topOrganizations[0]?.messages ?? 0;

  return (
    <>
      {isError ? (
        <ErrorBanner
          message={
            error instanceof Error
              ? error.message
              : "Couldn't refresh the overview. Showing the last loaded data."
          }
          retrying={isFetching}
          onRetry={() => void refetch()}
        />
      ) : null}

      {attention.length > 0 ? (
        <section
          className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-4 dark:border-amber-500/25 dark:bg-amber-500/10"
          aria-label="Needs your attention"
        >
          <p className="flex items-center gap-2 text-sm font-semibold text-amber-800 dark:text-amber-300">
            <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
            Needs your attention
            <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums dark:bg-amber-500/15">
              {attention.length}
            </span>
          </p>
          <ul className="mt-2 divide-y divide-amber-200/70 dark:divide-amber-500/15">
            {attention.map((item) => (
              <li
                key={item.text}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-sm text-amber-900 first:pt-1 last:pb-0 dark:text-amber-200"
              >
                <span className="min-w-0">{item.text}</span>
                <Link
                  href={item.href}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-amber-500/60"
                >
                  {item.cta}
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className={KPI_GRID_CLASS} aria-label="Platform totals">
        {stats.map((stat) => (
          <div key={stat.label} className="bg-card min-w-0 rounded-xl border p-5">
            <p className="text-muted-foreground truncate text-xs font-medium tracking-wide uppercase">
              {stat.label}
            </p>
            <p className="mt-1.5 text-[28px] leading-8 font-semibold tracking-tight tabular-nums">
              {stat.value.toLocaleString("en-US")}
            </p>
            <p className="text-muted-foreground mt-1 truncate text-xs">{stat.hint}</p>
          </div>
        ))}
      </section>

      {/* Secondary metrics as one strip, so they read as a snapshot
          under the headline totals instead of a second KPI row. */}
      <section className="bg-card min-w-0 rounded-xl border p-5" aria-label="Business snapshot">
        <h2 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
          Business snapshot
        </h2>
        <dl className="mt-3 grid gap-4 sm:grid-cols-2 sm:gap-0 sm:divide-x">
          {businessStats.map((stat, index) => (
            <div key={stat.label} className={cn("min-w-0", index === 0 ? "sm:pr-5" : "sm:pl-5")}>
              <dt className="text-muted-foreground truncate text-xs">{stat.label}</dt>
              <dd className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
                <span className="text-xl font-semibold tracking-tight tabular-nums">
                  {stat.value}
                </span>
                <span className="text-muted-foreground text-xs">{stat.hint}</span>
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="grid gap-4 xl:grid-cols-2">
        <SectionCard
          title="Message volume"
          description="Incoming and outgoing messages per day · last 14 days (Asia/Kathmandu)"
        >
          <MessageTrendChart data={analytics.messageTrend} />
        </SectionCard>

        <SectionCard
          title="Conversations by channel"
          description="Share of conversations started in the last 30 days, by provider"
        >
          <ProviderDonut data={analytics.conversationsByProvider} />
        </SectionCard>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <SectionCard
          title="Growth"
          description="New organizations, workspaces and users per week · last 8 weeks"
        >
          <GrowthChart data={analytics.growth} />
        </SectionCard>

        <SectionCard title="Top organizations" description="By message volume · last 30 days">
          {analytics.topOrganizations.length === 0 ? (
            <ChartEmptyState icon={Building2} message="No messages in the last 30 days." />
          ) : (
            <ul className="divide-y">
              {analytics.topOrganizations.map((org, index) => (
                <li key={org.organizationId} className="flex items-center gap-3 py-2.5">
                  <span className="text-muted-foreground w-5 shrink-0 text-right text-sm tabular-nums">
                    {index + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 truncate text-sm font-medium">{org.name}</span>
                      {org.planName ? (
                        <Badge variant="info" className="hidden shrink-0 sm:inline-flex">
                          {org.planName}
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="hidden shrink-0 sm:inline-flex">
                          No plan
                        </Badge>
                      )}
                    </span>
                    <span
                      className="bg-muted mt-1.5 block h-1 overflow-hidden rounded-full"
                      aria-hidden="true"
                    >
                      <span
                        className="bg-primary block h-full rounded-full"
                        style={{
                          width: `${topOrgMax > 0 ? Math.max(2, (org.messages / topOrgMax) * 100) : 0}%`,
                        }}
                      />
                    </span>
                  </span>
                  <span className="shrink-0 text-right text-sm font-medium tabular-nums">
                    {org.messages.toLocaleString("en-US")}{" "}
                    <span className="text-muted-foreground text-xs font-normal">messages</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <SectionCard
          title="Organizations by plan"
          description="Current subscription plan per organization"
        >
          {planTotal === 0 ? (
            <ChartEmptyState icon={CreditCard} message="No organizations yet." />
          ) : (
            <ul className="divide-y">
              {analytics.organizationsByPlan.map((entry) => (
                <li
                  key={entry.planName}
                  className="flex items-center justify-between gap-3 py-2.5 text-sm"
                >
                  <span className="min-w-0 truncate font-medium">{entry.planName}</span>
                  <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
                    <span className="font-medium">
                      {entry.organizations.toLocaleString("en-US")}
                    </span>
                    <span className="text-muted-foreground w-10 text-right text-xs">
                      {shareLabel(entry.organizations, planTotal)}
                    </span>
                  </span>
                </li>
              ))}
              {analytics.organizationsWithoutPlan > 0 ? (
                <li className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  <span className="text-muted-foreground min-w-0 truncate">No plan assigned</span>
                  <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
                    <span className="font-medium">
                      {analytics.organizationsWithoutPlan.toLocaleString("en-US")}
                    </span>
                    <span className="text-muted-foreground w-10 text-right text-xs">
                      {shareLabel(analytics.organizationsWithoutPlan, planTotal)}
                    </span>
                  </span>
                </li>
              ) : null}
            </ul>
          )}
        </SectionCard>

        <SectionCard
          title="Subscriptions by status"
          description="Current subscription status per organization"
        >
          {analytics.subscriptionsByStatus.length === 0 ? (
            <ChartEmptyState icon={CreditCard} message="No subscriptions yet." />
          ) : (
            <ul className="divide-y">
              {analytics.subscriptionsByStatus.map((entry) => {
                const meta = statusMeta[entry.status];
                return (
                  <li
                    key={entry.status}
                    className="flex items-center justify-between gap-3 py-2.5 text-sm"
                  >
                    <span className="flex min-w-0 items-center gap-2 font-medium">
                      <span
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          meta?.dotClass ?? "bg-muted-foreground",
                        )}
                        aria-hidden="true"
                      />
                      <span className="truncate">{meta?.label ?? entry.status}</span>
                    </span>
                    <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
                      <span className="font-medium">{entry.count.toLocaleString("en-US")}</span>
                      <span className="text-muted-foreground w-10 text-right text-xs">
                        {shareLabel(entry.count, subscriptionTotal)}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </SectionCard>
      </div>

      <section
        className="bg-card overflow-hidden rounded-xl border"
        aria-label="Recent platform activity"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b px-5 py-4">
          <div className="min-w-0">
            <h2 className={CARD_TITLE_CLASS}>Recent platform activity</h2>
            <p className="text-muted-foreground mt-1 text-xs">
              Superadmin actions recorded in the platform audit log.
            </p>
          </div>
          <Link
            href="/admin/audit"
            className="text-primary inline-flex shrink-0 items-center gap-1 rounded-md text-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            View audit log
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </Link>
        </div>
        {recentAudit.length === 0 ? (
          <div className="px-5 py-5">
            <ChartEmptyState
              icon={ScrollText}
              className="h-40"
              message="No platform actions recorded yet. Granting or revoking a platform admin will appear here."
            />
          </div>
        ) : (
          <ul className="divide-y">
            {recentAudit.map((entry) => (
              <li
                key={entry.id}
                className="hover:bg-muted/50 flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3"
              >
                <span className="bg-muted max-w-full truncate rounded-md px-1.5 py-0.5 text-xs font-medium">
                  {actionLabel(entry.action)}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm">
                  {entry.actorEmail}
                  {entry.targetType ? (
                    <span className="text-muted-foreground">
                      {" "}
                      → {entry.targetType.replace(/_/g, " ")}
                      {entry.targetId ? ` · ${entry.targetId.slice(0, 8)}…` : ""}
                    </span>
                  ) : null}
                </span>
                <time
                  dateTime={entry.createdAt}
                  className="text-muted-foreground shrink-0 text-xs tabular-nums"
                >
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
