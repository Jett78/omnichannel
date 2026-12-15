import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";

/**
 * Read client: the global Prisma client, or a transaction client when
 * enforcement counts inside the same transaction that creates the row
 * (Phase D race safety — count + create must see one snapshot).
 */
export type EntitlementDbClient = typeof prisma | Prisma.TransactionClient;
import {
  ENTITLEMENT_KEYS,
  ENTITLEMENT_REGISTRY,
  isEntitlementKey,
  normalizeEntitlementValue,
  type EntitlementKey,
  type EntitlementValue,
} from "@/lib/entitlements-registry";

export * from "@/lib/entitlements-registry";

export type EntitlementSource = "plan" | "override" | "default";

export interface EffectiveEntitlements {
  subscription: {
    id: string;
    status: string;
    billingInterval: string;
    enforcementMode: string;
    currentPeriodStart: Date | null;
    currentPeriodEnd: Date | null;
    statusChangedAt: Date;
    graceEndsAt: Date | null;
  } | null;
  plan: { id: string; code: string; version: number; name: string } | null;
  values: Record<EntitlementKey, EntitlementValue>;
  /** Where each effective value came from, for admin/customer UI. */
  sources: Record<EntitlementKey, EntitlementSource>;
}

/**
 * The organization's current subscription: the newest non-CANCELLED
 * row. Plan changes cancel the previous row and create a new one, so
 * history is preserved and "current" stays unambiguous.
 */
/**
 * Only the fields entitlement computation reads. Plan prices are
 * deliberately excluded — loading them for every organization on an
 * admin page was pure waste.
 */
const currentSubscriptionSelect = {
  id: true,
  organizationId: true,
  status: true,
  billingInterval: true,
  enforcementMode: true,
  currentPeriodStart: true,
  currentPeriodEnd: true,
  statusChangedAt: true,
  graceEndsAt: true,
  plan: {
    select: {
      id: true,
      code: true,
      version: true,
      name: true,
      entitlements: { select: { key: true, value: true } },
    },
  },
} as const;

export async function getCurrentSubscription(
  organizationId: string,
  client: EntitlementDbClient = prisma,
) {
  return client.subscription.findFirst({
    where: { organizationId, status: { not: "CANCELLED" } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: currentSubscriptionSelect,
  });
}

type CurrentSubscription = NonNullable<Awaited<ReturnType<typeof getCurrentSubscription>>>;

/** Pure fold: plan entitlements + overrides → effective values. */
function computeEffectiveEntitlements(
  subscription: CurrentSubscription | null,
  overrides: { key: string; value: unknown; workspaceId: string | null }[],
): EffectiveEntitlements {
  const values = {} as Record<EntitlementKey, EntitlementValue>;
  const sources = {} as Record<EntitlementKey, EntitlementSource>;
  for (const key of ENTITLEMENT_KEYS) {
    values[key] = ENTITLEMENT_REGISTRY[key].default;
    sources[key] = "default";
  }
  if (subscription) {
    for (const row of subscription.plan.entitlements) {
      if (!isEntitlementKey(row.key)) continue;
      values[row.key] = normalizeEntitlementValue(row.key, row.value);
      sources[row.key] = "plan";
    }
  }
  // Org-level first, workspace-level wins (NULLS sort last in Postgres,
  // so order explicitly rather than trusting the query sort).
  const ordered = [
    ...overrides.filter((o) => o.workspaceId === null),
    ...overrides.filter((o) => o.workspaceId !== null),
  ];
  for (const override of ordered) {
    if (!isEntitlementKey(override.key)) continue;
    values[override.key] = normalizeEntitlementValue(override.key, override.value);
    sources[override.key] = "override";
  }
  return {
    subscription: subscription
      ? {
          id: subscription.id,
          status: subscription.status,
          billingInterval: subscription.billingInterval,
          enforcementMode: subscription.enforcementMode,
          currentPeriodStart: subscription.currentPeriodStart,
          currentPeriodEnd: subscription.currentPeriodEnd,
          statusChangedAt: subscription.statusChangedAt,
          graceEndsAt: subscription.graceEndsAt,
        }
      : null,
    plan: subscription
      ? {
          id: subscription.plan.id,
          code: subscription.plan.code,
          version: subscription.plan.version,
          name: subscription.plan.name,
        }
      : null,
    values,
    sources,
  };
}

export async function getEffectiveEntitlements(
  organizationId: string,
  workspaceId?: string,
  client: EntitlementDbClient = prisma,
): Promise<EffectiveEntitlements> {
  const subscription = await getCurrentSubscription(organizationId, client);
  const now = new Date();
  const overrides = await client.entitlementOverride.findMany({
    where: {
      organizationId,
      startsAt: { lte: now },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      // Org-level always; workspace-level only for the asked workspace.
      AND: [{ OR: [{ workspaceId: null }, ...(workspaceId ? [{ workspaceId }] : [])] }],
    },
    orderBy: [{ workspaceId: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    select: { key: true, value: true, workspaceId: true },
  });
  return computeEffectiveEntitlements(subscription, overrides);
}

/**
 * Batched org-level effective entitlements for a PAGE of organizations
 * (admin lists): two scoped queries total — current subscriptions
 * (with plan entitlements) and active org-level overrides —
 * instead of two queries per organization. Workspace-level overrides
 * are excluded, matching getEffectiveEntitlements(orgId) with no
 * workspace argument.
 */
export async function getEffectiveEntitlementsForOrganizations(
  organizationIds: string[],
  client: EntitlementDbClient = prisma,
): Promise<Map<string, EffectiveEntitlements>> {
  const result = new Map<string, EffectiveEntitlements>();
  if (organizationIds.length === 0) return result;
  const now = new Date();
  const [subscriptions, overrides] = await Promise.all([
    client.subscription.findMany({
      where: { organizationId: { in: organizationIds }, status: { not: "CANCELLED" } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: currentSubscriptionSelect,
    }),
    client.entitlementOverride.findMany({
      where: {
        organizationId: { in: organizationIds },
        workspaceId: null,
        startsAt: { lte: now },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { key: true, value: true, workspaceId: true, organizationId: true },
    }),
  ]);
  const currentByOrg = new Map<string, CurrentSubscription>();
  for (const subscription of subscriptions) {
    if (!currentByOrg.has(subscription.organizationId)) {
      currentByOrg.set(subscription.organizationId, subscription);
    }
  }
  const overridesByOrg = new Map<string, typeof overrides>();
  for (const override of overrides) {
    const list = overridesByOrg.get(override.organizationId) ?? [];
    list.push(override);
    overridesByOrg.set(override.organizationId, list);
  }
  for (const organizationId of organizationIds) {
    result.set(
      organizationId,
      computeEffectiveEntitlements(
        currentByOrg.get(organizationId) ?? null,
        overridesByOrg.get(organizationId) ?? [],
      ),
    );
  }
  return result;
}

export interface OrganizationUsage {
  /** Distinct users with a membership in any of the org's workspaces. */
  seats: number;
  /** PENDING invitations across the org's workspaces (future seats). */
  pendingInvitations: number;
  /**
   * Seat usage for members.max (Phase D): members + pending
   * invitations. A pending invite reserves a seat, so enforcement and
   * the usage report both compare THIS figure against the limit.
   */
  seatsWithPending: number;
  channelsConnected: number;
  channelsTotal: number;
  /**
   * Channel usage for channels.max (Phase D): every channel in the
   * org except the dev-only MOCK provider and DISCONNECTED rows.
   * EXPIRED/ERROR channels still occupy a slot — the account is
   * connected, just unhealthy; disconnecting frees the slot.
   */
  channelsCounted: number;
  workspaces: number;
  teams: number;
  /**
   * Distinct conversations with non-system message activity in the
   * current Asia/Kathmandu calendar month, across the org.
   */
  conversationsThisMonth: number;
  /** AiUsageLog rows in the current calendar month (UTC). */
  aiActionsThisMonth: number;
  /** Input+output tokens this calendar month (metered rows only). */
  aiTokensThisMonth: number;
  knowledgeEntries: number;
  knowledgeDocuments: number;
  /** Sum of KnowledgeDocument.sizeBytes (stored at upload time). */
  knowledgeStorageBytes: number;
  automationRulesEnabled: number;
  webhooks: number;
  /** Usage keyed by entitlement key, for limit comparison in UI. */
  byKey: Partial<Record<EntitlementKey, number>>;
}

/** Kathmandu is UTC+05:45 year-round (no DST). */
const KATHMANDU_OFFSET_MS = (5 * 60 + 45) * 60 * 1000;

/** UTC instant of the current Asia/Kathmandu calendar month start. */
export function kathmanduMonthStart(now: Date = new Date()): Date {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kathmandu",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return new Date(Date.UTC(get("year"), get("month") - 1, 1) - KATHMANDU_OFFSET_MS);
}

/**
 * Distinct conversations with any non-system message activity since
 * `since`, across one organization's workspaces. One aggregate
 * query — never loads message or workspace rows.
 */
export async function countActiveConversations(
  organizationId: string,
  since: Date,
  client: EntitlementDbClient = prisma,
): Promise<number> {
  const rows = await client.$queryRaw<{ count: bigint }[]>`
    SELECT count(DISTINCT m."conversationId") AS count
    FROM "Message" m
    JOIN "Conversation" c ON c.id = m."conversationId"
    JOIN "Workspace" w ON w.id = c."workspaceId"
    WHERE w."organizationId" = ${organizationId}
      AND m.type NOT IN ('SYSTEM', 'PRIVATE_NOTE')
      AND m."createdAt" >= ${since}
  `;
  return Number(rows[0]?.count ?? 0);
}

export async function getOrganizationUsage(
  organizationId: string,
  client: EntitlementDbClient = prisma,
): Promise<OrganizationUsage> {
  const byOrg = await getOrganizationUsageForOrganizations([organizationId], client);
  return byOrg.get(organizationId) as OrganizationUsage;
}

/**
 * Batched usage for a PAGE of organizations (admin lists): a fixed
 * set of grouped queries scoped to the page's workspaces, however
 * many organizations are on the page — instead of ~15 queries per
 * organization. Semantics identical to the single-org version.
 */
export async function getOrganizationUsageForOrganizations(
  organizationIds: string[],
  client: EntitlementDbClient = prisma,
): Promise<Map<string, OrganizationUsage>> {
  const result = new Map<string, OrganizationUsage>();
  if (organizationIds.length === 0) return result;

  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const conversationsSince = kathmanduMonthStart();
  const now = new Date();

  // Every aggregate is grouped BY ORGANIZATION in SQL and scoped to
  // the requested organizations, so each query returns at most one
  // row per organization (channels: per status/provider combo) —
  // never one row per workspace, and the workspace id list itself
  // is never materialized in the app. Query count is fixed however
  // many organizations/workspaces exist in total.
  type OrgCount = { organizationId: string; count: bigint };
  const [
    workspaceRows,
    seatRows,
    pendingRows,
    channelRows,
    teamRows,
    conversationRows,
    aiRows,
    knowledgeEntryRows,
    knowledgeDocumentRows,
    automationRows,
    webhookRows,
  ] = await Promise.all([
    client.workspace.groupBy({
      by: ["organizationId"],
      where: { organizationId: { in: organizationIds } },
      _count: { _all: true },
    }),
    // Distinct members per organization (a user in two workspaces of
    // the same org is one seat).
    client.$queryRaw<OrgCount[]>`
      SELECT w."organizationId" AS "organizationId",
             count(DISTINCT m."userId")::bigint AS count
      FROM "WorkspaceMember" m
      JOIN "Workspace" w ON w.id = m."workspaceId"
      WHERE w."organizationId" = ANY(${organizationIds})
      GROUP BY w."organizationId"`,
    client.$queryRaw<OrgCount[]>`
      SELECT w."organizationId" AS "organizationId", count(*)::bigint AS count
      FROM "Invitation" i
      JOIN "Workspace" w ON w.id = i."workspaceId"
      WHERE w."organizationId" = ANY(${organizationIds})
        AND i.status = 'PENDING' AND i."expiresAt" > ${now}
      GROUP BY w."organizationId"`,
    client.$queryRaw<
      Array<{ organizationId: string; status: string; provider: string; count: bigint }>
    >`
      SELECT w."organizationId" AS "organizationId",
             ch.status::text AS status, ch.provider::text AS provider,
             count(*)::bigint AS count
      FROM "Channel" ch
      JOIN "Workspace" w ON w.id = ch."workspaceId"
      WHERE w."organizationId" = ANY(${organizationIds})
      GROUP BY w."organizationId", ch.status, ch.provider`,
    client.$queryRaw<OrgCount[]>`
      SELECT w."organizationId" AS "organizationId", count(*)::bigint AS count
      FROM "Team" t
      JOIN "Workspace" w ON w.id = t."workspaceId"
      WHERE w."organizationId" = ANY(${organizationIds})
      GROUP BY w."organizationId"`,
    // Distinct conversations with non-system activity this Kathmandu
    // month, per organization.
    client.$queryRaw<OrgCount[]>`
      SELECT w."organizationId" AS "organizationId",
             count(DISTINCT m."conversationId")::bigint AS count
      FROM "Message" m
      JOIN "Conversation" c ON c.id = m."conversationId"
      JOIN "Workspace" w ON w.id = c."workspaceId"
      WHERE w."organizationId" = ANY(${organizationIds})
        AND m.type NOT IN ('SYSTEM', 'PRIVATE_NOTE')
        AND m."createdAt" >= ${conversationsSince}
      GROUP BY w."organizationId"`,
    client.$queryRaw<
      Array<{ organizationId: string; count: bigint; tokens: bigint }>
    >`
      SELECT w."organizationId" AS "organizationId",
             count(*)::bigint AS count,
             coalesce(sum(coalesce(a."inputTokens", 0)
                        + coalesce(a."outputTokens", 0)), 0)::bigint AS tokens
      FROM "AiUsageLog" a
      JOIN "Workspace" w ON w.id = a."workspaceId"
      WHERE w."organizationId" = ANY(${organizationIds})
        AND a."createdAt" >= ${monthStart}
      GROUP BY w."organizationId"`,
    client.$queryRaw<OrgCount[]>`
      SELECT w."organizationId" AS "organizationId", count(*)::bigint AS count
      FROM "KnowledgeEntry" k
      JOIN "Workspace" w ON w.id = k."workspaceId"
      WHERE w."organizationId" = ANY(${organizationIds})
      GROUP BY w."organizationId"`,
    client.$queryRaw<
      Array<{ organizationId: string; count: bigint; bytes: bigint }>
    >`
      SELECT w."organizationId" AS "organizationId",
             count(*)::bigint AS count,
             coalesce(sum(k."sizeBytes"), 0)::bigint AS bytes
      FROM "KnowledgeDocument" k
      JOIN "Workspace" w ON w.id = k."workspaceId"
      WHERE w."organizationId" = ANY(${organizationIds})
      GROUP BY w."organizationId"`,
    client.$queryRaw<OrgCount[]>`
      SELECT w."organizationId" AS "organizationId", count(*)::bigint AS count
      FROM "AutomationRule" r
      JOIN "Workspace" w ON w.id = r."workspaceId"
      WHERE w."organizationId" = ANY(${organizationIds}) AND r.enabled
      GROUP BY w."organizationId"`,
    client.$queryRaw<OrgCount[]>`
      SELECT w."organizationId" AS "organizationId", count(*)::bigint AS count
      FROM "OutgoingWebhook" h
      JOIN "Workspace" w ON w.id = h."workspaceId"
      WHERE w."organizationId" = ANY(${organizationIds})
      GROUP BY w."organizationId"`,
  ]);

  const blank = (): OrganizationUsage => ({
    seats: 0,
    pendingInvitations: 0,
    seatsWithPending: 0,
    channelsConnected: 0,
    channelsTotal: 0,
    channelsCounted: 0,
    workspaces: 0,
    teams: 0,
    conversationsThisMonth: 0,
    aiActionsThisMonth: 0,
    aiTokensThisMonth: 0,
    knowledgeEntries: 0,
    knowledgeDocuments: 0,
    knowledgeStorageBytes: 0,
    automationRulesEnabled: 0,
    webhooks: 0,
    byKey: {},
  });
  for (const organizationId of organizationIds) result.set(organizationId, blank());

  for (const row of workspaceRows) {
    const usage = result.get(row.organizationId);
    if (usage) usage.workspaces = row._count._all;
  }
  for (const row of seatRows) {
    const usage = result.get(row.organizationId);
    if (usage) usage.seats = Number(row.count);
  }
  for (const row of pendingRows) {
    const usage = result.get(row.organizationId);
    if (usage) usage.pendingInvitations = Number(row.count);
  }
  for (const row of channelRows) {
    const usage = result.get(row.organizationId);
    if (!usage) continue;
    const count = Number(row.count);
    usage.channelsTotal += count;
    if (row.status === "CONNECTED") usage.channelsConnected += count;
    if (row.provider !== "MOCK" && row.status !== "DISCONNECTED") {
      usage.channelsCounted += count;
    }
  }
  for (const row of teamRows) {
    const usage = result.get(row.organizationId);
    if (usage) usage.teams = Number(row.count);
  }
  for (const row of conversationRows) {
    const usage = result.get(row.organizationId);
    if (usage) usage.conversationsThisMonth = Number(row.count);
  }
  for (const row of aiRows) {
    const usage = result.get(row.organizationId);
    if (!usage) continue;
    usage.aiActionsThisMonth = Number(row.count);
    usage.aiTokensThisMonth = Number(row.tokens);
  }
  for (const row of knowledgeEntryRows) {
    const usage = result.get(row.organizationId);
    if (usage) usage.knowledgeEntries = Number(row.count);
  }
  for (const row of knowledgeDocumentRows) {
    const usage = result.get(row.organizationId);
    if (!usage) continue;
    usage.knowledgeDocuments = Number(row.count);
    usage.knowledgeStorageBytes = Number(row.bytes);
  }
  for (const row of automationRows) {
    const usage = result.get(row.organizationId);
    if (usage) usage.automationRulesEnabled = Number(row.count);
  }
  for (const row of webhookRows) {
    const usage = result.get(row.organizationId);
    if (usage) usage.webhooks = Number(row.count);
  }

  for (const usage of result.values()) {
    usage.seatsWithPending = usage.seats + usage.pendingInvitations;
    usage.byKey = {
      "members.max": usage.seatsWithPending,
      "channels.max": usage.channelsCounted,
      "workspaces.max": usage.workspaces,
      "teams.max": usage.teams,
      "conversations.monthly.max": usage.conversationsThisMonth,
      "ai.actions.monthly": usage.aiActionsThisMonth,
      "ai.tokens.monthly": usage.aiTokensThisMonth,
      "knowledge.entries.max": usage.knowledgeEntries,
      "knowledge.documents.max": usage.knowledgeDocuments,
      "knowledge.storage.bytes": usage.knowledgeStorageBytes,
      "automation.rules.max": usage.automationRulesEnabled,
      "webhooks.max": usage.webhooks,
    };
  }
  return result;
}
