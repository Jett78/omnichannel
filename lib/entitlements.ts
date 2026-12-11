import { prisma } from "@/lib/prisma";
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
export async function getCurrentSubscription(organizationId: string) {
  return prisma.subscription.findFirst({
    where: { organizationId, status: { not: "CANCELLED" } },
    orderBy: { createdAt: "desc" },
    include: {
      plan: { include: { entitlements: true, prices: true } },
      addons: true,
    },
  });
}

export async function getEffectiveEntitlements(
  organizationId: string,
  workspaceId?: string,
): Promise<EffectiveEntitlements> {
  const subscription = await getCurrentSubscription(organizationId);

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

  const now = new Date();
  const overrides = await prisma.entitlementOverride.findMany({
    where: {
      organizationId,
      startsAt: { lte: now },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      // Org-level always; workspace-level only for the asked workspace.
      AND: [{ OR: [{ workspaceId: null }, ...(workspaceId ? [{ workspaceId }] : [])] }],
    },
    orderBy: [{ workspaceId: "asc" }, { createdAt: "asc" }],
  });
  // Org-level (workspaceId null sorts first in Postgres ASC? NULLS LAST
  // by default — so apply explicitly: org-level first, workspace wins).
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

export interface OrganizationUsage {
  /** Distinct users with a membership in any of the org's workspaces. */
  seats: number;
  /** PENDING invitations across the org's workspaces (future seats). */
  pendingInvitations: number;
  channelsConnected: number;
  channelsTotal: number;
  workspaces: number;
  teams: number;
  /** AiUsageLog rows in the current calendar month (UTC). */
  aiActionsThisMonth: number;
  knowledgeEntries: number;
  knowledgeDocuments: number;
  /** Sum of KnowledgeDocument.sizeBytes (stored at upload time). */
  knowledgeStorageBytes: number;
  automationRulesEnabled: number;
  webhooks: number;
  /** Usage keyed by entitlement key, for limit comparison in UI. */
  byKey: Partial<Record<EntitlementKey, number>>;
}

export async function getOrganizationUsage(
  organizationId: string,
): Promise<OrganizationUsage> {
  const workspaces = await prisma.workspace.findMany({
    where: { organizationId },
    select: { id: true },
  });
  const workspaceIds = workspaces.map((w) => w.id);
  const inOrg = { workspaceId: { in: workspaceIds } };

  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);

  const [
    seatRows,
    pendingInvitations,
    channelsConnected,
    channelsTotal,
    teams,
    aiActionsThisMonth,
    knowledgeEntries,
    knowledgeDocuments,
    storage,
    automationRulesEnabled,
    webhooks,
  ] = await Promise.all([
    prisma.workspaceMember.findMany({
      where: inOrg,
      select: { userId: true },
      distinct: ["userId"],
    }),
    prisma.invitation.count({
      where: { ...inOrg, status: "PENDING", expiresAt: { gt: new Date() } },
    }),
    prisma.channel.count({ where: { ...inOrg, status: "CONNECTED" } }),
    prisma.channel.count({ where: inOrg }),
    prisma.team.count({ where: inOrg }),
    prisma.aiUsageLog.count({ where: { ...inOrg, createdAt: { gte: monthStart } } }),
    prisma.knowledgeEntry.count({ where: inOrg }),
    prisma.knowledgeDocument.count({ where: inOrg }),
    prisma.knowledgeDocument.aggregate({ where: inOrg, _sum: { sizeBytes: true } }),
    prisma.automationRule.count({ where: { ...inOrg, enabled: true } }),
    prisma.outgoingWebhook.count({ where: inOrg }),
  ]);

  const usage: OrganizationUsage = {
    seats: seatRows.length,
    pendingInvitations,
    channelsConnected,
    channelsTotal,
    workspaces: workspaceIds.length,
    teams,
    aiActionsThisMonth,
    knowledgeEntries,
    knowledgeDocuments,
    knowledgeStorageBytes: storage._sum.sizeBytes ?? 0,
    automationRulesEnabled,
    webhooks,
    byKey: {},
  };
  usage.byKey = {
    "members.max": usage.seats,
    "channels.max": usage.channelsConnected,
    "workspaces.max": usage.workspaces,
    "teams.max": usage.teams,
    "ai.actions.monthly": usage.aiActionsThisMonth,
    "knowledge.entries.max": usage.knowledgeEntries,
    "knowledge.documents.max": usage.knowledgeDocuments,
    "knowledge.storage.bytes": usage.knowledgeStorageBytes,
    "automation.rules.max": usage.automationRulesEnabled,
    "webhooks.max": usage.webhooks,
  };
  return usage;
}
