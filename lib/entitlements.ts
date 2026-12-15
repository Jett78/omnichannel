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

export type EntitlementSource = "plan" | "addon" | "override" | "default";

export interface EffectiveEntitlements {
  subscription: {
    id: string;
    status: string;
    billingInterval: string;
    enforcementMode: string;
    currentPeriodStart: Date | null;
    currentPeriodEnd: Date | null;
    trialEndsAt: Date | null;
    cancelAtPeriodEnd: boolean;
    pendingPlanId: string | null;
    pendingInterval: string | null;
    statusChangedAt: Date;
    graceEndsAt: Date | null;
  } | null;
  plan: { id: string; code: string; version: number; name: string } | null;
  values: Record<EntitlementKey, EntitlementValue>;
  /** Where each effective value came from, for admin/customer UI. */
  sources: Record<EntitlementKey, EntitlementSource>;
  /** Add-on quantities folded into `values` (quantity keys only). */
  addons: Partial<Record<EntitlementKey, number>>;
}

/**
 * The organization's current subscription: the newest non-CANCELLED
 * row. Plan changes cancel the previous row and create a new one, so
 * history is preserved and "current" stays unambiguous.
 */
export async function getCurrentSubscription(
  organizationId: string,
  client: EntitlementDbClient = prisma,
) {
  return client.subscription.findFirst({
    where: { organizationId, status: { not: "CANCELLED" } },
    orderBy: { createdAt: "desc" },
    include: {
      plan: { include: { entitlements: true, prices: true } },
      addons: true,
    },
  });
}


type CurrentSubscription = NonNullable<Awaited<ReturnType<typeof getCurrentSubscription>>>;

/** Pure fold: plan entitlements + add-ons + overrides → effective values. */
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
  const addons: Partial<Record<EntitlementKey, number>> = {};
  if (subscription) {
    for (const row of subscription.plan.entitlements) {
      if (!isEntitlementKey(row.key)) continue;
      values[row.key] = normalizeEntitlementValue(row.key, row.value);
      sources[row.key] = "plan";
    }
    for (const addon of subscription.addons) {
      if (!isEntitlementKey(addon.key)) continue;
      if (ENTITLEMENT_REGISTRY[addon.key].kind !== "quantity") continue;
      addons[addon.key] = (addons[addon.key] ?? 0) + addon.quantity;
      const current = values[addon.key];
      // Unlimited stays unlimited; add-ons only raise finite limits.
      if (typeof current === "number") {
        values[addon.key] = current + addon.quantity;
        sources[addon.key] = "addon";
      }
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
          trialEndsAt: subscription.trialEndsAt,
          cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
          pendingPlanId: subscription.pendingPlanId,
          pendingInterval: subscription.pendingInterval,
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
    addons,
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
    orderBy: [{ workspaceId: "asc" }, { createdAt: "asc" }],
  });
  return computeEffectiveEntitlements(subscription, overrides);
}

/**
 * Batched org-level effective entitlements for a PAGE of organizations
 * (admin lists): two scoped queries total — current subscriptions
 * (with plan entitlements + add-ons) and active org-level overrides —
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
      include: {
        plan: { include: { entitlements: true, prices: true } },
        addons: true,
      },
    }),
    client.entitlementOverride.findMany({
      where: {
        organizationId: { in: organizationIds },
        workspaceId: null,
        startsAt: { lte: now },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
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
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");
  return new Date(Date.UTC(get("year"), get("month") - 1, 1) - KATHMANDU_OFFSET_MS);
}

/**
 * Distinct conversations with any non-system message activity since
 * `since`, across the given workspaces. One aggregate query — never
 * loads message rows.
 */
export async function countActiveConversations(
  workspaceIds: string[],
  since: Date,
  client: EntitlementDbClient = prisma,
): Promise<number> {
  if (workspaceIds.length === 0) return 0;
  const rows = await client.$queryRaw<{ count: bigint }[]>`
    SELECT count(DISTINCT m."conversationId") AS count
    FROM "Message" m
    JOIN "Conversation" c ON c.id = m."conversationId"
    WHERE c."workspaceId" = ANY(${workspaceIds})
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

  const workspaces = await client.workspace.findMany({
    where: { organizationId: { in: organizationIds } },
    select: { id: true, organizationId: true },
  });
  const orgByWorkspace = new Map(workspaces.map((w) => [w.id, w.organizationId]));
  const workspaceIds = workspaces.map((w) => w.id);
  const inOrg = { workspaceId: { in: workspaceIds } };

  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const conversationsSince = kathmanduMonthStart();

  const [
    seatRows,
    pendingByWorkspace,
    channelsByWorkspace,
    teamsByWorkspace,
    conversationRows,
    aiByWorkspace,
    knowledgeEntriesByWorkspace,
    knowledgeDocumentsByWorkspace,
    automationByWorkspace,
    webhooksByWorkspace,
  ] = await Promise.all([
    // Distinct members per organization (a user in two workspaces of
    // the same org is one seat).
    workspaceIds.length === 0
      ? Promise.resolve([] as { organizationId: string; count: bigint }[])
      : client.$queryRaw<{ organizationId: string; count: bigint }[]>`
          SELECT w."organizationId" AS "organizationId", count(DISTINCT m."userId") AS count
          FROM "WorkspaceMember" m
          JOIN "Workspace" w ON w.id = m."workspaceId"
          WHERE m."workspaceId" = ANY(${workspaceIds})
          GROUP BY w."organizationId"
        `,
    client.invitation.groupBy({
      by: ["workspaceId"],
      where: { ...inOrg, status: "PENDING", expiresAt: { gt: new Date() } },
      _count: { _all: true },
    }),
    client.channel.groupBy({
      by: ["workspaceId", "status", "provider"],
      where: inOrg,
      _count: { _all: true },
    }),
    client.team.groupBy({ by: ["workspaceId"], where: inOrg, _count: { _all: true } }),
    // Distinct conversations with non-system activity this Kathmandu
    // month, per organization.
    workspaceIds.length === 0
      ? Promise.resolve([] as { organizationId: string; count: bigint }[])
      : client.$queryRaw<{ organizationId: string; count: bigint }[]>`
          SELECT w."organizationId" AS "organizationId",
                 count(DISTINCT m."conversationId") AS count
          FROM "Message" m
          JOIN "Conversation" c ON c.id = m."conversationId"
          JOIN "Workspace" w ON w.id = c."workspaceId"
          WHERE c."workspaceId" = ANY(${workspaceIds})
            AND m.type NOT IN ('SYSTEM', 'PRIVATE_NOTE')
            AND m."createdAt" >= ${conversationsSince}
          GROUP BY w."organizationId"
        `,
    client.aiUsageLog.groupBy({
      by: ["workspaceId"],
      where: { ...inOrg, createdAt: { gte: monthStart } },
      _count: { _all: true },
      _sum: { inputTokens: true, outputTokens: true },
    }),
    client.knowledgeEntry.groupBy({
      by: ["workspaceId"],
      where: inOrg,
      _count: { _all: true },
    }),
    client.knowledgeDocument.groupBy({
      by: ["workspaceId"],
      where: inOrg,
      _count: { _all: true },
      _sum: { sizeBytes: true },
    }),
    client.automationRule.groupBy({
      by: ["workspaceId"],
      where: { ...inOrg, enabled: true },
      _count: { _all: true },
    }),
    client.outgoingWebhook.groupBy({
      by: ["workspaceId"],
      where: inOrg,
      _count: { _all: true },
    }),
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
  const usageFor = (workspaceId: string) => {
    const organizationId = orgByWorkspace.get(workspaceId);
    return organizationId ? result.get(organizationId) : undefined;
  };

  for (const workspace of workspaces) {
    const usage = result.get(workspace.organizationId);
    if (usage) usage.workspaces += 1;
  }
  for (const row of seatRows) {
    const usage = result.get(row.organizationId);
    if (usage) usage.seats = Number(row.count);
  }
  for (const row of pendingByWorkspace) {
    const usage = usageFor(row.workspaceId);
    if (usage) usage.pendingInvitations += row._count._all;
  }
  for (const row of channelsByWorkspace) {
    const usage = usageFor(row.workspaceId);
    if (!usage) continue;
    usage.channelsTotal += row._count._all;
    if (row.status === "CONNECTED") usage.channelsConnected += row._count._all;
    if (row.provider !== "MOCK" && row.status !== "DISCONNECTED") {
      usage.channelsCounted += row._count._all;
    }
  }
  for (const row of teamsByWorkspace) {
    const usage = usageFor(row.workspaceId);
    if (usage) usage.teams += row._count._all;
  }
  for (const row of conversationRows) {
    const usage = result.get(row.organizationId);
    if (usage) usage.conversationsThisMonth = Number(row.count);
  }
  for (const row of aiByWorkspace) {
    const usage = usageFor(row.workspaceId);
    if (!usage) continue;
    usage.aiActionsThisMonth += row._count._all;
    usage.aiTokensThisMonth +=
      (row._sum.inputTokens ?? 0) + (row._sum.outputTokens ?? 0);
  }
  for (const row of knowledgeEntriesByWorkspace) {
    const usage = usageFor(row.workspaceId);
    if (usage) usage.knowledgeEntries += row._count._all;
  }
  for (const row of knowledgeDocumentsByWorkspace) {
    const usage = usageFor(row.workspaceId);
    if (!usage) continue;
    usage.knowledgeDocuments += row._count._all;
    usage.knowledgeStorageBytes += row._sum.sizeBytes ?? 0;
  }
  for (const row of automationByWorkspace) {
    const usage = usageFor(row.workspaceId);
    if (usage) usage.automationRulesEnabled += row._count._all;
  }
  for (const row of webhooksByWorkspace) {
    const usage = usageFor(row.workspaceId);
    if (usage) usage.webhooks += row._count._all;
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
