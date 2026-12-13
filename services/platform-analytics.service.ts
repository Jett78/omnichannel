import { prisma } from "@/lib/prisma";
import type { Provider, SubscriptionStatus } from "@/generated/prisma/client";

/**
 * Platform analytics for the superadmin Overview (/admin) — the
 * platform-wide analog of the customer dashboard analytics
 * (services/analytics.service.ts). Every number is aggregated from
 * real rows across all organizations; nothing is sampled or faked.
 *
 * Definitions:
 * - Message direction uses Message.direction (INBOUND = from the
 *   customer contact, OUTBOUND = sent by the workspace), excluding
 *   SYSTEM and PRIVATE_NOTE messages — same rule as the customer
 *   analytics incoming/outgoing split.
 * - Day/week/month buckets are Asia/Kathmandu calendar boundaries
 *   (the platform's home timezone). Note the customer analytics
 *   service buckets by UTC day; the superadmin overview deliberately
 *   uses Kathmandu so "today" matches the operators' day.
 * - "Current subscription" = newest non-CANCELLED row per
 *   organization (same rule as lib/entitlements.ts).
 * - Revenue = SUCCEEDED payments only, by paidAt.
 * - Soft-deleted organizations are excluded from current-state
 *   metrics (organization count, plan/status breakdown, top
 *   organizations, open/overdue invoices, attention counts).
 *   Historical activity (message trend, growth, revenue, AI usage)
 *   still includes them — it happened; deleting a customer does not
 *   rewrite platform history.
 */

const TIME_ZONE = "Asia/Kathmandu";
/** Kathmandu is UTC+05:45 year-round (no DST). */
const TZ_OFFSET_MS = (5 * 60 + 45) * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface MessageTrendPoint {
  day: string;
  incoming: number;
  outgoing: number;
}

export interface GrowthPoint {
  week: string;
  organizations: number;
  workspaces: number;
  users: number;
}

export interface PlatformAnalytics {
  messageTrend: MessageTrendPoint[];
  messagesLast14Days: number;
  conversationsByProvider: Array<{ provider: Provider; conversations: number }>;
  growth: GrowthPoint[];
  organizationsByPlan: Array<{ planName: string; organizations: number }>;
  organizationsWithoutPlan: number;
  subscriptionsByStatus: Array<{ status: SubscriptionStatus; count: number }>;
  revenueAllTime: number;
  revenueThisMonth: number;
  openInvoicesTotal: number;
  openInvoicesCount: number;
  aiActionsThisMonth: number;
  aiTokensThisMonth: number;
  topOrganizations: Array<{
    organizationId: string;
    name: string;
    planName: string | null;
    messages: number;
  }>;
  attention: {
    errorChannels: number;
    pastDue: number;
    readOnly: number;
    suspended: number;
    pendingBillingRequests: number;
    invitationsExpiringSoon: number;
    overdueInvoices: number;
  };
}

/** Kathmandu calendar date parts for an instant. */
function kathmanduParts(now: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return { year: get("year"), month: get("month"), day: get("day") };
}

/** UTC instant of Kathmandu midnight, `offsetDays` from today. */
function kathmanduDayStart(now: Date, offsetDays: number): Date {
  const { year, month, day } = kathmanduParts(now);
  return new Date(Date.UTC(year, month - 1, day) - TZ_OFFSET_MS + offsetDays * DAY_MS);
}

function kathmanduMonthStart(now: Date): Date {
  const { year, month } = kathmanduParts(now);
  return new Date(Date.UTC(year, month - 1, 1) - TZ_OFFSET_MS);
}

/** "2026-12-11" for the Kathmandu day starting at `dayStart`. */
function dayKey(dayStart: Date): string {
  return new Date(dayStart.getTime() + TZ_OFFSET_MS).toISOString().slice(0, 10);
}

function dayLabel(key: string): string {
  return new Date(`${key}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

type TrendRow = { day: string; incoming: number; outgoing: number };
type GrowthRow = { week: string; organizations: number; workspaces: number; users: number };

export const platformAnalyticsService = {
  async getPlatformAnalytics(now = new Date()): Promise<PlatformAnalytics> {
    const trendStart = kathmanduDayStart(now, -13);
    const monthStart = kathmanduMonthStart(now);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * DAY_MS);
    // Monday of the current Kathmandu week, then 7 weeks back.
    const todayStart = kathmanduDayStart(now, 0);
    const weekday = new Date(todayStart.getTime() + TZ_OFFSET_MS).getUTCDay(); // 0=Sun
    const mondayOffset = -((weekday + 6) % 7);
    const growthStart = new Date(todayStart.getTime() + (mondayOffset - 7 * 7) * DAY_MS);
    const invitationSoonBefore = new Date(now.getTime() + 48 * 60 * 60 * 1000);

    const [
      trendRows,
      providerRows,
      growthRows,
      currentSubscriptions,
      organizationCount,
      revenueAll,
      revenueMonth,
      openInvoices,
      overdueInvoices,
      aiMonth,
      topOrganizations,
      errorChannels,
      pendingBillingRequests,
      invitationsExpiringSoon,
    ] = await Promise.all([
      // Message volume per Kathmandu day, last 14 days.
      prisma.$queryRaw<TrendRow[]>`
        SELECT
          to_char(date_trunc('day', m."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${TIME_ZONE}), 'YYYY-MM-DD') AS day,
          count(*) FILTER (WHERE m.direction = 'INBOUND')::int AS incoming,
          count(*) FILTER (WHERE m.direction = 'OUTBOUND')::int AS outgoing
        FROM "Message" m
        WHERE m."createdAt" >= ${trendStart}
          AND m.type NOT IN ('SYSTEM', 'PRIVATE_NOTE')
        GROUP BY 1
        ORDER BY 1`,
      // Conversations started in the last 30 days, by channel provider.
      prisma.$queryRaw<Array<{ provider: Provider; conversations: number }>>`
        SELECT ch.provider AS provider, count(*)::int AS conversations
        FROM "Conversation" c
        JOIN "Channel" ch ON ch.id = c."channelId"
        WHERE c."createdAt" >= ${thirtyDaysAgo}
        GROUP BY ch.provider
        ORDER BY conversations DESC`,
      // New organizations / workspaces / users per Kathmandu week, 8 weeks.
      prisma.$queryRaw<GrowthRow[]>`
        SELECT
          to_char(w.week_start, 'YYYY-MM-DD') AS week,
          (SELECT count(*)::int FROM "Organization" o
             WHERE date_trunc('week', o."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${TIME_ZONE}) = w.week_start) AS organizations,
          (SELECT count(*)::int FROM "Workspace" ws
             WHERE date_trunc('week', ws."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${TIME_ZONE}) = w.week_start) AS workspaces,
          (SELECT count(*)::int FROM "User" u
             WHERE date_trunc('week', u."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${TIME_ZONE}) = w.week_start) AS users
        FROM (
          SELECT generate_series(
            date_trunc('week', ${growthStart}::timestamp AT TIME ZONE 'UTC' AT TIME ZONE ${TIME_ZONE}),
            date_trunc('week', ${now}::timestamp AT TIME ZONE 'UTC' AT TIME ZONE ${TIME_ZONE}),
            interval '1 week'
          ) AS week_start
        ) w
        ORDER BY w.week_start`,
      // Current subscription per organization (newest non-CANCELLED).
      prisma.$queryRaw<
        Array<{ organizationId: string; status: SubscriptionStatus; planName: string }>
      >`
        SELECT DISTINCT ON (s."organizationId")
          s."organizationId" AS "organizationId",
          s.status AS status,
          p.name AS "planName"
        FROM "Subscription" s
        JOIN "Plan" p ON p.id = s."planId"
        JOIN "Organization" o ON o.id = s."organizationId"
        WHERE s.status <> 'CANCELLED' AND o."deletedAt" IS NULL
        ORDER BY s."organizationId", s."createdAt" DESC, s.id DESC`,
      prisma.organization.count({ where: { deletedAt: null } }),
      prisma.payment.aggregate({
        where: { status: "SUCCEEDED" },
        _sum: { amount: true },
      }),
      prisma.payment.aggregate({
        where: { status: "SUCCEEDED", paidAt: { gte: monthStart } },
        _sum: { amount: true },
      }),
      prisma.invoice.aggregate({
        where: { status: "OPEN", organization: { deletedAt: null } },
        _sum: { total: true },
        _count: true,
      }),
      prisma.invoice.count({
        where: { status: "OPEN", dueAt: { lt: now }, organization: { deletedAt: null } },
      }),
      prisma.aiUsageLog.aggregate({
        where: { createdAt: { gte: monthStart } },
        _count: true,
        _sum: { inputTokens: true, outputTokens: true },
      }),
      // Top organizations by message volume, last 30 days.
      prisma.$queryRaw<
        Array<{
          organizationId: string;
          name: string;
          planName: string | null;
          messages: number;
        }>
      >`
        SELECT
          o.id AS "organizationId",
          o.name AS name,
          cur."planName" AS "planName",
          count(m.id)::int AS messages
        FROM "Message" m
        JOIN "Conversation" c ON c.id = m."conversationId"
        JOIN "Workspace" ws ON ws.id = c."workspaceId"
        JOIN "Organization" o ON o.id = ws."organizationId"
        LEFT JOIN LATERAL (
          SELECT p.name AS "planName"
          FROM "Subscription" s
          JOIN "Plan" p ON p.id = s."planId"
          WHERE s."organizationId" = o.id AND s.status <> 'CANCELLED'
          ORDER BY s."createdAt" DESC, s.id DESC
          LIMIT 1
        ) cur ON true
        WHERE m."createdAt" >= ${thirtyDaysAgo}
          AND m.type NOT IN ('SYSTEM', 'PRIVATE_NOTE')
          AND o."deletedAt" IS NULL
        GROUP BY o.id, o.name, cur."planName"
        ORDER BY messages DESC
        LIMIT 5`,
      prisma.channel.count({
        where: { status: "ERROR", workspace: { organization: { deletedAt: null } } },
      }),
      prisma.billingRequest.count({
        where: { status: "PENDING", organization: { deletedAt: null } },
      }),
      prisma.invitation.count({
        where: {
          status: "PENDING",
          expiresAt: { gt: now, lte: invitationSoonBefore },
          workspace: { organization: { deletedAt: null } },
        },
      }),
    ]);

    // Fill zero days so the trend always spans the full 14 days.
    const trendByDay = new Map(trendRows.map((row) => [row.day, row]));
    const messageTrend: MessageTrendPoint[] = [];
    let messagesLast14Days = 0;
    for (let i = 0; i < 14; i += 1) {
      const key = dayKey(new Date(trendStart.getTime() + i * DAY_MS));
      const row = trendByDay.get(key);
      const incoming = row?.incoming ?? 0;
      const outgoing = row?.outgoing ?? 0;
      messagesLast14Days += incoming + outgoing;
      messageTrend.push({ day: dayLabel(key), incoming, outgoing });
    }

    const growth: GrowthPoint[] = growthRows.map((row) => ({
      week: dayLabel(row.week),
      organizations: row.organizations,
      workspaces: row.workspaces,
      users: row.users,
    }));

    const planCounts = new Map<string, number>();
    const statusCounts = new Map<SubscriptionStatus, number>();
    for (const sub of currentSubscriptions) {
      planCounts.set(sub.planName, (planCounts.get(sub.planName) ?? 0) + 1);
      statusCounts.set(sub.status, (statusCounts.get(sub.status) ?? 0) + 1);
    }
    const statusOrder: SubscriptionStatus[] = [
      "TRIALING",
      "ACTIVE",
      "PAST_DUE",
      "READ_ONLY",
      "SUSPENDED",
    ];

    return {
      messageTrend,
      messagesLast14Days,
      conversationsByProvider: providerRows,
      growth,
      organizationsByPlan: [...planCounts.entries()]
        .map(([planName, organizations]) => ({ planName, organizations }))
        .sort((a, b) => b.organizations - a.organizations),
      organizationsWithoutPlan: Math.max(
        0,
        organizationCount - currentSubscriptions.length,
      ),
      subscriptionsByStatus: statusOrder
        .filter((status) => (statusCounts.get(status) ?? 0) > 0)
        .map((status) => ({ status, count: statusCounts.get(status) ?? 0 })),
      revenueAllTime: revenueAll._sum.amount ?? 0,
      revenueThisMonth: revenueMonth._sum.amount ?? 0,
      openInvoicesTotal: openInvoices._sum.total ?? 0,
      openInvoicesCount: openInvoices._count,
      aiActionsThisMonth: aiMonth._count,
      aiTokensThisMonth:
        (aiMonth._sum.inputTokens ?? 0) + (aiMonth._sum.outputTokens ?? 0),
      topOrganizations,
      attention: {
        errorChannels,
        pastDue: statusCounts.get("PAST_DUE") ?? 0,
        readOnly: statusCounts.get("READ_ONLY") ?? 0,
        suspended: statusCounts.get("SUSPENDED") ?? 0,
        pendingBillingRequests,
        invitationsExpiringSoon,
        overdueInvoices,
      },
    };
  },
};
