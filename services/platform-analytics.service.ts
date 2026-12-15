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
 * - Soft-deleted organizations are excluded from current-state
 *   metrics (organization count, plan/status breakdown, top
 *   organizations, attention counts).
 *   Historical activity (message trend, growth, AI usage)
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
    invitationsExpiringSoon: number;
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
type GrowthRow = { kind: string; week: string; count: number };

export const platformAnalyticsService = {
  /**
   * Platform-wide counts + latest audit entries for the Overview
   * header cards. Exact counts are inherently O(table) — Postgres
   * has no maintained row counters — so each alive-organization
   * count is computed as total (index-only scan) minus the
   * soft-deleted subset (joined from the normally tiny deleted
   * set), instead of hash-joining every message/conversation/
   * channel row through workspace + organization.
   */
  async getOverviewCounts() {
    const [rows, recentAudit] = await Promise.all([
      prisma.$queryRaw<
        Array<{
          userCount: bigint;
          platformAdminCount: bigint;
          workspaceCount: bigint;
          channelCount: bigint;
          connectedChannelCount: bigint;
          conversationCount: bigint;
          openConversationCount: bigint;
          messageCount: bigint;
        }>
      >`
        SELECT
          (SELECT count(*) FROM "User")::bigint AS "userCount",
          (SELECT count(*) FROM "User" WHERE "isPlatformAdmin")::bigint
            AS "platformAdminCount",
          ((SELECT count(*) FROM "Workspace")
            - (SELECT count(*) FROM "Workspace" w
               JOIN "Organization" o ON o.id = w."organizationId"
               WHERE o."deletedAt" IS NOT NULL))::bigint AS "workspaceCount",
          ((SELECT count(*) FROM "Channel")
            - (SELECT count(*) FROM "Channel" ch
               JOIN "Workspace" w ON w.id = ch."workspaceId"
               JOIN "Organization" o ON o.id = w."organizationId"
               WHERE o."deletedAt" IS NOT NULL))::bigint AS "channelCount",
          ((SELECT count(*) FROM "Channel" WHERE status = 'CONNECTED')
            - (SELECT count(*) FROM "Channel" ch
               JOIN "Workspace" w ON w.id = ch."workspaceId"
               JOIN "Organization" o ON o.id = w."organizationId"
               WHERE ch.status = 'CONNECTED'
                 AND o."deletedAt" IS NOT NULL))::bigint AS "connectedChannelCount",
          ((SELECT count(*) FROM "Conversation")
            - (SELECT count(*) FROM "Conversation" c
               JOIN "Workspace" w ON w.id = c."workspaceId"
               JOIN "Organization" o ON o.id = w."organizationId"
               WHERE o."deletedAt" IS NOT NULL))::bigint AS "conversationCount",
          ((SELECT count(*) FROM "Conversation" WHERE status = 'OPEN')
            - (SELECT count(*) FROM "Conversation" c
               JOIN "Workspace" w ON w.id = c."workspaceId"
               JOIN "Organization" o ON o.id = w."organizationId"
               WHERE c.status = 'OPEN'
                 AND o."deletedAt" IS NOT NULL))::bigint AS "openConversationCount",
          ((SELECT count(*) FROM "Message")
            - (SELECT count(*) FROM "Message" m
               JOIN "Conversation" c ON c.id = m."conversationId"
               JOIN "Workspace" w ON w.id = c."workspaceId"
               JOIN "Organization" o ON o.id = w."organizationId"
               WHERE o."deletedAt" IS NOT NULL))::bigint AS "messageCount"`,
      prisma.platformAuditLog.findMany({
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 10,
        select: {
          id: true,
          actorId: true,
          actorEmail: true,
          action: true,
          targetType: true,
          targetId: true,
          metadata: true,
          createdAt: true,
        },
      }),
    ]);
    const row = rows[0];
    return {
      userCount: Number(row?.userCount ?? 0),
      platformAdminCount: Number(row?.platformAdminCount ?? 0),
      workspaceCount: Number(row?.workspaceCount ?? 0),
      channelCount: Number(row?.channelCount ?? 0),
      connectedChannelCount: Number(row?.connectedChannelCount ?? 0),
      conversationCount: Number(row?.conversationCount ?? 0),
      openConversationCount: Number(row?.openConversationCount ?? 0),
      messageCount: Number(row?.messageCount ?? 0),
      recentAudit,
    };
  },

  async getPlatformAnalytics(now = new Date()): Promise<PlatformAnalytics> {
    const trendStart = kathmanduDayStart(now, -13);
    const monthStart = kathmanduMonthStart(now);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * DAY_MS);
    // Monday of the current Kathmandu week, then 7 weeks back.
    const todayStart = kathmanduDayStart(now, 0);
    const weekday = new Date(todayStart.getTime() + TZ_OFFSET_MS).getUTCDay(); // 0=Sun
    const mondayOffset = -((weekday + 6) % 7);
    const growthStart = new Date(todayStart.getTime() + (mondayOffset - 7 * 7) * DAY_MS);
    const growthEnd = new Date(growthStart.getTime() + 8 * 7 * DAY_MS);
    const invitationSoonBefore = new Date(now.getTime() + 48 * 60 * 60 * 1000);

    const [
      trendRows,
      providerRows,
      growthRows,
      currentSubscriptions,
      organizationCount,
      aiMonth,
      topOrganizations,
      errorChannels,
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
      // New organizations / workspaces / users per Kathmandu week,
      // 8 weeks. ONE range-bounded grouped pass per table (the old
      // shape ran 24 correlated subqueries, each a full scan with a
      // date_trunc over every row — 326ms at just 10k users).
      prisma.$queryRaw<GrowthRow[]>`
        SELECT kind,
          to_char(week_start, 'YYYY-MM-DD') AS week,
          count(*)::int AS count
        FROM (
          SELECT 'organizations' AS kind,
            date_trunc('week', "createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${TIME_ZONE}) AS week_start
          FROM "Organization"
          WHERE "createdAt" >= ${growthStart} AND "createdAt" < ${growthEnd}
          UNION ALL
          SELECT 'workspaces',
            date_trunc('week', "createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${TIME_ZONE})
          FROM "Workspace"
          WHERE "createdAt" >= ${growthStart} AND "createdAt" < ${growthEnd}
          UNION ALL
          SELECT 'users',
            date_trunc('week', "createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${TIME_ZONE})
          FROM "User"
          WHERE "createdAt" >= ${growthStart} AND "createdAt" < ${growthEnd}
        ) rows
        GROUP BY kind, week_start
        ORDER BY week_start`,
      // Current subscription per organization (newest non-CANCELLED),
      // aggregated in SQL by plan + status — the result is bounded
      // by plans x statuses, never one row per organization.
      prisma.$queryRaw<
        Array<{ status: SubscriptionStatus; planName: string; count: number }>
      >`
        SELECT status, "planName", count(*)::int AS count
        FROM (
          SELECT DISTINCT ON (s."organizationId")
            s.status AS status,
            p.name AS "planName"
          FROM "Subscription" s
          JOIN "Plan" p ON p.id = s."planId"
          JOIN "Organization" o ON o.id = s."organizationId"
          WHERE s.status <> 'CANCELLED' AND o."deletedAt" IS NULL
          ORDER BY s."organizationId", s."createdAt" DESC, s.id DESC
        ) cur
        GROUP BY status, "planName"`,
      prisma.organization.count({ where: { deletedAt: null } }),
      prisma.aiUsageLog.aggregate({
        where: { createdAt: { gte: monthStart } },
        _count: true,
        _sum: { inputTokens: true, outputTokens: true },
      }),
      // Top organizations by message volume, last 30 days.
      // Messages are pre-aggregated per conversation (index-only
      // scan on the createdAt composite) before joining up to
      // organizations, so the joins carry one row per conversation
      // instead of one per message.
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
          sum(mc.n)::int AS messages
        FROM (
          SELECT "conversationId", count(*)::int AS n
          FROM "Message"
          WHERE "createdAt" >= ${thirtyDaysAgo}
            AND type NOT IN ('SYSTEM', 'PRIVATE_NOTE')
          GROUP BY "conversationId"
        ) mc
        JOIN "Conversation" c ON c.id = mc."conversationId"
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
        WHERE o."deletedAt" IS NULL
        GROUP BY o.id, o.name, cur."planName"
        ORDER BY messages DESC, o.id ASC
        LIMIT 5`,
      // Alive-organization counts as total minus the soft-deleted
      // subset: the deleted side joins from the (normally tiny)
      // deleted set instead of hash-joining the whole table.
      prisma.$queryRaw<Array<{ count: bigint }>>`
        SELECT (
          (SELECT count(*) FROM "Channel" WHERE status = 'ERROR')
          - (SELECT count(*) FROM "Channel" ch
             JOIN "Workspace" w ON w.id = ch."workspaceId"
             JOIN "Organization" o ON o.id = w."organizationId"
             WHERE ch.status = 'ERROR' AND o."deletedAt" IS NOT NULL)
        )::bigint AS count`,
      prisma.$queryRaw<Array<{ count: bigint }>>`
        SELECT (
          (SELECT count(*) FROM "Invitation"
           WHERE status = 'PENDING'
             AND "expiresAt" > ${now} AND "expiresAt" <= ${invitationSoonBefore})
          - (SELECT count(*) FROM "Invitation" i
             JOIN "Workspace" w ON w.id = i."workspaceId"
             JOIN "Organization" o ON o.id = w."organizationId"
             WHERE i.status = 'PENDING'
               AND i."expiresAt" > ${now} AND i."expiresAt" <= ${invitationSoonBefore}
               AND o."deletedAt" IS NOT NULL)
        )::bigint AS count`,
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

    const growthByWeek = new Map<string, GrowthPoint>();
    for (let i = 0; i < 8; i += 1) {
      const key = dayKey(new Date(growthStart.getTime() + i * 7 * DAY_MS));
      growthByWeek.set(key, {
        week: dayLabel(key),
        organizations: 0,
        workspaces: 0,
        users: 0,
      });
    }
    for (const row of growthRows) {
      const point = growthByWeek.get(row.week);
      if (!point) continue;
      if (row.kind === "organizations") point.organizations = row.count;
      else if (row.kind === "workspaces") point.workspaces = row.count;
      else if (row.kind === "users") point.users = row.count;
    }
    const growth: GrowthPoint[] = [...growthByWeek.values()];

    const planCounts = new Map<string, number>();
    const statusCounts = new Map<SubscriptionStatus, number>();
    let currentSubscriptionTotal = 0;
    for (const sub of currentSubscriptions) {
      planCounts.set(sub.planName, (planCounts.get(sub.planName) ?? 0) + sub.count);
      statusCounts.set(sub.status, (statusCounts.get(sub.status) ?? 0) + sub.count);
      currentSubscriptionTotal += sub.count;
    }
    const statusOrder: SubscriptionStatus[] = ["ACTIVE", "PAST_DUE", "READ_ONLY", "SUSPENDED"];

    return {
      messageTrend,
      messagesLast14Days,
      conversationsByProvider: providerRows,
      growth,
      organizationsByPlan: [...planCounts.entries()]
        .map(([planName, organizations]) => ({ planName, organizations }))
        .sort((a, b) => b.organizations - a.organizations),
      organizationsWithoutPlan: Math.max(0, organizationCount - currentSubscriptionTotal),
      subscriptionsByStatus: statusOrder
        .filter((status) => (statusCounts.get(status) ?? 0) > 0)
        .map((status) => ({ status, count: statusCounts.get(status) ?? 0 })),
      aiActionsThisMonth: aiMonth._count,
      aiTokensThisMonth: (aiMonth._sum.inputTokens ?? 0) + (aiMonth._sum.outputTokens ?? 0),
      topOrganizations,
      attention: {
        errorChannels: Number(errorChannels[0]?.count ?? 0),
        pastDue: statusCounts.get("PAST_DUE") ?? 0,
        readOnly: statusCounts.get("READ_ONLY") ?? 0,
        suspended: statusCounts.get("SUSPENDED") ?? 0,
        invitationsExpiringSoon: Number(invitationsExpiringSoon[0]?.count ?? 0),
      },
    };
  },
};
