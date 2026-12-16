import {
  clampPageSize,
  matchingOrganizationIdsByName,
  normalizeAdminSearch,
  resolvePage,
  type AdminSort,
} from "@/lib/admin-list";
import { verifyAdminPassword } from "@/lib/admin-password";
import { QUANTITY_KEYS } from "@/lib/entitlements-registry";
import {
  ENTITLEMENT_KEYS,
  ENTITLEMENT_REGISTRY,
  getCurrentSubscription,
  getEffectiveEntitlements,
  getEffectiveEntitlementsForOrganizations,
  getOrganizationUsage,
  getOrganizationUsageForOrganizations,
  isEntitlementKey,
  normalizeEntitlementValue,
  type EntitlementKey,
} from "@/lib/entitlements";
import { AppError } from "@/lib/errors";
import { logPlatformAction, type PlatformAdmin } from "@/lib/platform-admin";
import { prisma } from "@/lib/prisma";
import { slugify } from "@/lib/slug";
import {
  assignSubscriptionSchema,
  createEntitlementOverrideSchema,
  createPlanSchema,
  permanentDeletePlanSchema,
  updatePlanSchema,
  updateSubscriptionSchema,
  type AssignSubscriptionInput,
  type CreateEntitlementOverrideInput,
  type CreatePlanInput,
  type PermanentDeletePlanInput,
  type UpdatePlanInput,
  type UpdateSubscriptionInput,
} from "@/lib/validations";
import type { Prisma } from "@/generated/prisma/client";

/**
 * Plans & subscriptions administration (Phase C — SHADOW mode).
 *
 * Rules enforced here (these are about plan integrity, not customer
 * usage — usage enforcement is Phase D):
 *  - Plans are editable in place (Jeet, 2026-12-11, superseding the
 *    Phase C published-immutable rule): entitlement edits apply to
 *    current subscribers immediately (the entitlement engine reads
 *    PlanEntitlement rows live); price edits change the displayed
 *    plan price (there is no billing/invoicing — plans are assigned
 *    manually and expiry is extended by hand).
 *    Clone-to-new-version remains available for staged changes.
 *  - Delete: a plan with any subscription history is
 *    ARCHIVED instead of hard-deleted (hidden, unassignable,
 *    existing subscribers unaffected). Zero-history plans hard-delete.
 *    Delete permanently (password-gated, Jeet 2026-12-16) removes
 *    the plan and its subscriptions; affected organizations become
 *    no-plan (never blocked, registry defaults).
 *    No plan is protected from archive/delete — Internal included
 *    (Jeet, 2026-12-16).
 *  - One current (non-CANCELLED) subscription per organization; plan
 *    changes cancel the old row and create a new one (history kept).
 *  - Entitlement keys must exist in the code registry.
 * Every mutation writes a PlatformAuditLog row. Callers MUST have
 * passed requirePlatformAdminApi/Page first.
 */

function assertEntitlementEntries(entitlements: Record<string, unknown>) {
  for (const [key, value] of Object.entries(entitlements)) {
    if (!isEntitlementKey(key)) {
      throw AppError.badRequest(`Unknown entitlement key: ${key}`);
    }
    const kind = ENTITLEMENT_REGISTRY[key].kind;
    if (kind === "feature" && typeof value !== "boolean") {
      throw AppError.badRequest(`${key} is a feature flag and must be true or false`);
    }
    if (kind === "quantity" && value !== null && typeof value !== "number") {
      throw AppError.badRequest(`${key} is a quantity and must be a number or null (unlimited)`);
    }
  }
}

/** Plan code is internal-only, derived from the name (Jeet: name is enough). */
function planCodeBase(name: string): string {
  const base = slugify(name).slice(0, 40).replace(/-+$/g, "");
  return base === "workspace" || base.length < 2 ? "plan" : base;
}

type PlanCodeClient = Pick<typeof prisma, "plan">;

/** First free code for base: base, base-2, base-3… (excluding self). */
async function uniquePlanCode(
  client: PlanCodeClient,
  base: string,
  excludePlanId?: string,
): Promise<string> {
  for (let suffix = 1; ; suffix++) {
    const candidate = suffix === 1 ? base : `${base}-${suffix}`;
    const clash = await client.plan.findFirst({
      where: { code: candidate, ...(excludePlanId ? { id: { not: excludePlanId } } : {}) },
      select: { id: true },
    });
    if (!clash) return candidate;
  }
}

async function planWithCounts(planId: string) {
  return prisma.plan.findUnique({
    where: { id: planId },
    include: {
      prices: { orderBy: { interval: "asc" } },
      entitlements: true,
      _count: { select: { subscriptions: true } },
    },
  });
}

/**
 * Subscription + overrides rows for a given set of organizations
 * (one page, or the single detail organization): two scoped queries
 * regardless of how many organizations exist in total.
 */
async function subscriptionRowsForOrganizations(
  organizations: { id: string; name: string; slug: string }[],
) {
  const organizationIds = organizations.map((o) => o.id);
  const [subscriptions, overrides] = await Promise.all([
    prisma.subscription.findMany({
      where: { organizationId: { in: organizationIds }, status: { not: "CANCELLED" } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        organizationId: true,
        status: true,
        billingInterval: true,
        enforcementMode: true,
        currentPeriodStart: true,
        currentPeriodEnd: true,
        plan: { select: { id: true, code: true, version: true, name: true } },
      },
    }),
    // Overrides are admin-granted exceptions (few per organization);
    // capped newest-first so the page payload stays bounded even if
    // years of expired rows accumulate.
    prisma.entitlementOverride.findMany({
      where: { organizationId: { in: organizationIds } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 1000,
      select: {
        id: true,
        organizationId: true,
        workspaceId: true,
        key: true,
        value: true,
        reason: true,
        startsAt: true,
        expiresAt: true,
      },
    }),
  ]);
  const currentByOrg = new Map<string, (typeof subscriptions)[number]>();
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
  return organizations.map((organization) => {
    const subscription = currentByOrg.get(organization.id) ?? null;
    return {
      organization,
      subscription: subscription
        ? {
            id: subscription.id,
            plan: subscription.plan,
            status: subscription.status,
            billingInterval: subscription.billingInterval,
            enforcementMode: subscription.enforcementMode,
            currentPeriodStart: subscription.currentPeriodStart,
            currentPeriodEnd: subscription.currentPeriodEnd,
          }
        : null,
      overrides: (overridesByOrg.get(organization.id) ?? []).map((o) => ({
        id: o.id,
        workspaceId: o.workspaceId,
        key: o.key,
        value: o.value,
        reason: o.reason,
        startsAt: o.startsAt,
        expiresAt: o.expiresAt,
      })),
    };
  });
}

export const platformPlansService = {
  async listPlans() {
    // Plans are bounded by nature (admin-created, a handful of
    // versions); their SUBSCRIBERS are not — subscriber counts come
    // from one grouped aggregate, never by loading subscription rows.
    const [plans, subscriberRows, affectedOrgRows] = await Promise.all([
      prisma.plan.findMany({
        orderBy: [{ sortOrder: "asc" }, { code: "asc" }, { version: "desc" }],
        select: {
          id: true,
          code: true,
          version: true,
          name: true,
          description: true,
          status: true,
          isPublic: true,
          sortOrder: true,
          prices: {
            orderBy: { interval: "asc" },
            select: {
              interval: true,
              currency: true,
              amount: true,
              compareAtAmount: true,
            },
          },
          entitlements: { select: { key: true, value: true } },
          _count: { select: { subscriptions: true, prices: true, entitlements: true } },
        },
      }),
      // Current subscribers per plan, excluding soft-deleted
      // organizations (the _count history above still includes
      // them — it is the delete guard).
      prisma.$queryRaw<Array<{ planId: string; count: bigint }>>`
        SELECT s."planId" AS "planId", count(*)::bigint AS count
        FROM "Subscription" s
        JOIN "Organization" o ON o.id = s."organizationId"
        WHERE s.status <> 'CANCELLED' AND o."deletedAt" IS NULL
        GROUP BY s."planId"`,
      // Distinct organizations ever subscribed per plan (incl.
      // cancelled/soft-deleted) — permanent-delete dialog count.
      prisma.$queryRaw<Array<{ planId: string; count: bigint }>>`
        SELECT s."planId" AS "planId",
               count(DISTINCT s."organizationId")::bigint AS count
        FROM "Subscription" s
        GROUP BY s."planId"`,
    ]);
    const subscribersByPlan = new Map(
      subscriberRows.map((row) => [row.planId, Number(row.count)]),
    );
    const affectedOrgsByPlan = new Map(
      affectedOrgRows.map((row) => [row.planId, Number(row.count)]),
    );
    return plans.map((plan) => ({
      id: plan.id,
      code: plan.code,
      version: plan.version,
      name: plan.name,
      description: plan.description,
      status: plan.status,
      isPublic: plan.isPublic,
      sortOrder: plan.sortOrder,
      prices: plan.prices.map((p) => ({
        interval: p.interval,
        currency: p.currency,
        amount: p.amount,
        compareAtAmount: p.compareAtAmount,
      })),
      entitlements: Object.fromEntries(plan.entitlements.map((e) => [e.key, e.value])) as Record<
        string,
        unknown
      >,
      subscriberCount: subscribersByPlan.get(plan.id) ?? 0,
      /** All subscription rows ever (incl. cancelled) — delete guard. */
      totalSubscriptionCount: plan._count.subscriptions,
      /** Any history referencing this plan blocks hard delete. */
      historyCount: plan._count.subscriptions,
      /** Distinct organizations ever subscribed — permanent delete. */
      affectedOrganizationCount: affectedOrgsByPlan.get(plan.id) ?? 0,
      priceCount: plan._count.prices,
      entitlementCount: plan._count.entitlements,
    }));
  },

  /**
   * Create a DRAFT plan. Version = next for the code. Entitlements
   * and prices clone from `cloneFromPlanId` or start at registry
   * defaults (quantities 0 / features off, prices 0) for the admin
   * to shape before publishing.
   */
  async createPlan(admin: PlatformAdmin, rawInput: CreatePlanInput) {
    const input = createPlanSchema.parse(rawInput);

    let entitlements: { key: string; value: Prisma.InputJsonValue }[] = ENTITLEMENT_KEYS.map(
      (key) => ({ key, value: ENTITLEMENT_REGISTRY[key].default as Prisma.InputJsonValue }),
    );
    let prices: { interval: "MONTH" | "YEAR"; amount: number; compareAtAmount: number | null }[] = [
      { interval: "YEAR", amount: 0, compareAtAmount: null },
      { interval: "MONTH", amount: 0, compareAtAmount: null },
    ];

    let cloneSource: Awaited<ReturnType<typeof planWithCounts>> = null;
    if (input.cloneFromPlanId) {
      cloneSource = await planWithCounts(input.cloneFromPlanId);
      if (!cloneSource) throw AppError.badRequest("Plan to clone from does not exist");
      entitlements = cloneSource.entitlements.map((e) => ({
        key: e.key,
        value: e.value as Prisma.InputJsonValue,
      }));
      prices = cloneSource.prices.map((p) => ({
        interval: p.interval,
        amount: p.amount,
        compareAtAmount: p.compareAtAmount,
      }));
    }

    // Clone-to-new-version (same name) keeps the source code and bumps
    // version; any other create derives a deduped code from the name.
    const isNewVersion = cloneSource !== null && input.name === cloneSource.name;
    const code =
      isNewVersion && cloneSource
        ? cloneSource.code
        : await uniquePlanCode(prisma, planCodeBase(input.name));
    const version = isNewVersion
      ? ((
          await prisma.plan.findFirst({
            where: { code },
            orderBy: { version: "desc" },
            select: { version: true },
          })
        )?.version ?? 0) + 1
      : 1;

    const plan = await prisma.plan.create({
      data: {
        code,
        version,
        name: input.name,
        description: input.description ?? null,
        status: "DRAFT",
        isPublic: input.isPublic,
        sortOrder: input.sortOrder,
        prices: { create: prices },
        entitlements: { create: entitlements },
      },
      include: { prices: true, entitlements: true },
    });
    await logPlatformAction(admin, "plan.created", {
      targetType: "plan",
      targetId: plan.id,
      metadata: {
        code: plan.code,
        version: plan.version,
        name: plan.name,
        clonedFrom: input.cloneFromPlanId ?? null,
      },
    });
    return plan;
  },

  /**
   * Edit a plan in place (any status). Entitlement changes apply to
   * current subscribers immediately. Audit metadata lists the
   * changed fields.
   */
  async updatePlan(admin: PlatformAdmin, planId: string, rawInput: UpdatePlanInput) {
    const input = updatePlanSchema.parse(rawInput);
    const plan = await prisma.plan.findUnique({
      where: { id: planId },
      include: { prices: true, entitlements: true },
    });
    if (!plan) throw AppError.notFound("Plan not found");
    if (input.entitlements) assertEntitlementEntries(input.entitlements);

    const changed: string[] = [];
    if (input.name !== undefined && input.name !== plan.name) changed.push("name");
    if (input.description !== undefined && input.description !== plan.description)
      changed.push("description");
    if (input.isPublic !== undefined && input.isPublic !== plan.isPublic) changed.push("isPublic");
    if (input.sortOrder !== undefined && input.sortOrder !== plan.sortOrder)
      changed.push("sortOrder");
    if (input.prices) {
      for (const price of input.prices) {
        const existing = plan.prices.find(
          (p) => p.interval === price.interval && p.currency === "NPR",
        );
        if (
          !existing ||
          existing.amount !== price.amount ||
          existing.compareAtAmount !== (price.compareAtAmount ?? null)
        ) {
          changed.push(`price.${price.interval}`);
        }
      }
    }
    if (input.entitlements) {
      const current = new Map(plan.entitlements.map((e) => [e.key, e.value]));
      for (const [key, value] of Object.entries(input.entitlements)) {
        if (JSON.stringify(current.get(key) ?? null) !== JSON.stringify(value ?? null)) {
          changed.push(`entitlement.${key}`);
        }
      }
    }

    let derivedCode: string | undefined;
    await prisma.$transaction(async (tx) => {
      if (input.name !== undefined && input.name !== plan.name) {
        derivedCode = await uniquePlanCode(tx, planCodeBase(input.name), planId);
        if (derivedCode !== plan.code && !changed.includes("code")) changed.push("code");
      }
      await tx.plan.update({
        where: { id: planId },
        data: {
          name: input.name,
          code: derivedCode,
          description: input.description,
          isPublic: input.isPublic,
          sortOrder: input.sortOrder,
        },
      });
      if (input.prices) {
        for (const price of input.prices) {
          await tx.planPrice.upsert({
            where: {
              planId_currency_interval: {
                planId,
                currency: "NPR",
                interval: price.interval,
              },
            },
            update: { amount: price.amount, compareAtAmount: price.compareAtAmount ?? null },
            create: {
              planId,
              currency: "NPR",
              interval: price.interval,
              amount: price.amount,
              compareAtAmount: price.compareAtAmount ?? null,
            },
          });
        }
      }
      if (input.entitlements) {
        for (const [key, value] of Object.entries(input.entitlements)) {
          await tx.planEntitlement.upsert({
            where: { planId_key: { planId, key } },
            update: { value: value as Prisma.InputJsonValue },
            create: { planId, key, value: value as Prisma.InputJsonValue },
          });
        }
      }
    });
    const subscriberCount = await prisma.subscription.count({
      where: { planId, status: { not: "CANCELLED" }, organization: { deletedAt: null } },
    });
    await logPlatformAction(admin, "plan.updated", {
      targetType: "plan",
      targetId: planId,
      metadata: {
        code: derivedCode ?? plan.code,
        version: plan.version,
        status: plan.status,
        changed,
        subscriberCount,
      },
    });
    return planWithCounts(planId);
  },

  async setPlanStatus(admin: PlatformAdmin, planId: string, status: "PUBLISHED" | "ARCHIVED") {
    const plan = await prisma.plan.findUnique({ where: { id: planId } });
    if (!plan) throw AppError.notFound("Plan not found");
    if (status === "PUBLISHED" && plan.status === "PUBLISHED") {
      return plan;
    }
    if (status === "ARCHIVED" && plan.status === "ARCHIVED") {
      return plan;
    }
    const unarchiving = status === "PUBLISHED" && plan.status === "ARCHIVED";
    const updated = await prisma.plan.update({ where: { id: planId }, data: { status } });
    await logPlatformAction(
      admin,
      status === "ARCHIVED" ? "plan.archived" : unarchiving ? "plan.unarchived" : "plan.published",
      {
        targetType: "plan",
        targetId: planId,
        metadata: { code: plan.code, version: plan.version, name: plan.name },
      },
    );
    return updated;
  },

  /**
   * Delete a plan. Zero-history plans hard-delete (prices and
   * entitlements cascade). A plan referenced by any subscription
   * (current or historical) is ARCHIVED instead: hidden from
   * assignment, existing subscribers keep working on it.
   */
  async deletePlan(admin: PlatformAdmin, planId: string) {
    const plan = await prisma.plan.findUnique({
      where: { id: planId },
      include: {
        _count: {
          select: {
            subscriptions: true,
          },
        },
      },
    });
    if (!plan) throw AppError.notFound("Plan not found");
    const historyCount = plan._count.subscriptions;
    if (historyCount > 0) {
      if (plan.status !== "ARCHIVED") {
        await prisma.plan.update({ where: { id: planId }, data: { status: "ARCHIVED" } });
      }
      await logPlatformAction(admin, "plan.archived", {
        targetType: "plan",
        targetId: planId,
        metadata: {
          code: plan.code,
          version: plan.version,
          name: plan.name,
          via: "delete",
          subscriptions: plan._count.subscriptions,
        },
      });
      return { id: planId, deleted: false, archived: true, historyCount };
    }
    await prisma.plan.delete({ where: { id: planId } });
    await logPlatformAction(admin, "plan.deleted", {
      targetType: "plan",
      targetId: planId,
      metadata: { code: plan.code, version: plan.version, name: plan.name },
    });
    return { id: planId, deleted: true, archived: false, historyCount: 0 };
  },

  /**
   * Permanently delete a plan (password-gated, like org purge):
   * removes this plan row (one version) and EVERY subscription
   * referencing it, current and historical. Affected organizations
   * become no-plan — never blocked, registry-default entitlements,
   * org-level overrides kept. Prices/entitlements cascade. Other
   * versions of the same code are untouched.
   */
  async deletePlanPermanently(
    admin: PlatformAdmin,
    planId: string,
    rawInput: PermanentDeletePlanInput,
    requestHeaders: Headers,
  ) {
    const input = permanentDeletePlanSchema.parse(rawInput);
    const plan = await prisma.plan.findUnique({
      where: { id: planId },
      select: { id: true, code: true, version: true, name: true, status: true },
    });
    if (!plan) throw AppError.notFound("Plan not found");

    await verifyAdminPassword(
      admin,
      input.password,
      requestHeaders,
      "Incorrect password — the plan was not permanently deleted.",
    );

    const counts = await prisma.$transaction(async (tx) => {
      const current = await tx.plan.findUnique({
        where: { id: planId },
        select: { id: true },
      });
      if (!current) throw AppError.notFound("Plan not found");
      const affected = await tx.subscription.groupBy({
        by: ["organizationId"],
        where: { planId },
      });
      const [prices, entitlements] = await Promise.all([
        tx.planPrice.count({ where: { planId } }),
        tx.planEntitlement.count({ where: { planId } }),
      ]);
      const subscriptions = await tx.subscription.deleteMany({ where: { planId } });
      await tx.plan.delete({ where: { id: planId } });
      return {
        subscriptions: subscriptions.count,
        organizations: affected.length,
        prices,
        entitlements,
      };
    });

    await logPlatformAction(admin, "plan.deleted_permanently", {
      targetType: "plan",
      targetId: planId,
      metadata: {
        code: plan.code,
        version: plan.version,
        name: plan.name,
        status: plan.status,
        counts,
      },
    });
    return { id: planId, deleted: true, permanent: true, counts };
  },

  /**
   * One page of organizations with their current subscription +
   * overrides (20/page), server-side search (organization name/slug)
   * and status filter. Subscriptions/overrides are loaded scoped to
   * the page's organizations only.
   */
  async listSubscriptionsPage(input: {
    search?: string;
    status?: string;
    page?: number;
    pageSize?: number;
  }) {
    const pageSize = clampPageSize(input.pageSize);
    const search = normalizeAdminSearch(input.search);
    const status = input.status ?? "ALL";
    const matchedOrgIds = search
      ? await matchingOrganizationIdsByName(search)
      : null;
    const where: Prisma.OrganizationWhereInput = {
      deletedAt: null,
      ...(search
        ? matchedOrgIds
          ? { id: { in: matchedOrgIds } }
          : {
              OR: [
                { name: { contains: search, mode: "insensitive" as const } },
                { slug: { contains: search, mode: "insensitive" as const } },
              ],
            }
        : {}),
      ...(status === "ALL"
        ? {}
        : status === "NO_PLAN"
          ? { subscriptions: { none: { status: { not: "CANCELLED" as const } } } }
          : {
              subscriptions: {
                some: {
                  status: status as Prisma.EnumSubscriptionStatusFilter["equals"],
                },
              },
            }),
    };
    const total = await prisma.organization.count({ where });
    const { page, totalPages, skip } = resolvePage(total, input.page, pageSize);
    const organizations = await prisma.organization.findMany({
      where,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      skip,
      take: pageSize,
      select: { id: true, name: true, slug: true },
    });
    const items = await subscriptionRowsForOrganizations(organizations);
    return { items, total, page, pageSize, totalPages };
  },

  /**
   * Assign (or change) an organization's plan. The previous current
   * subscription is CANCELLED and a new ACTIVE row created with the
   * paid period starting now, preserving history.
   */
  async assignSubscription(admin: PlatformAdmin, rawInput: AssignSubscriptionInput) {
    const input = assignSubscriptionSchema.parse(rawInput);
    const [organization, plan] = await Promise.all([
      prisma.organization.findUnique({
        where: { id: input.organizationId },
        select: { id: true, name: true, deletedAt: true },
      }),
      prisma.plan.findUnique({ where: { id: input.planId } }),
    ]);
    if (!organization || organization.deletedAt) {
      throw AppError.notFound("Organization not found");
    }
    if (!plan) throw AppError.badRequest("Plan does not exist");
    if (plan.status !== "PUBLISHED") {
      throw AppError.badRequest(
        `Plan ${plan.code} v${plan.version} is ${plan.status} — only PUBLISHED plans can be assigned`,
      );
    }

    const now = new Date();
    const periodEnd = input.currentPeriodEnd
      ? new Date(input.currentPeriodEnd)
      : new Date(
          now.getTime() + (input.billingInterval === "YEAR" ? 365 : 30) * 24 * 60 * 60 * 1000,
        );

    const subscription = await prisma.$transaction(async (tx) => {
      const previous = await tx.subscription.findFirst({
        where: { organizationId: organization.id, status: { not: "CANCELLED" } },
        orderBy: { createdAt: "desc" },
      });
      if (previous) {
        await tx.subscription.update({
          where: { id: previous.id },
          data: { status: "CANCELLED" },
        });
      }
      return tx.subscription.create({
        data: {
          organizationId: organization.id,
          planId: plan.id,
          status: "ACTIVE",
          billingInterval: input.billingInterval,
          enforcementMode: input.enforcementMode,
          currentPeriodStart: now,
          currentPeriodEnd: periodEnd,
        },
        include: { plan: { select: { id: true, code: true, version: true, name: true } } },
      });
    });

    await logPlatformAction(admin, "subscription.assigned", {
      targetType: "subscription",
      targetId: subscription.id,
      metadata: {
        organizationId: organization.id,
        organizationName: organization.name,
        planCode: plan.code,
        planVersion: plan.version,
        status: subscription.status,
        billingInterval: subscription.billingInterval,
        enforcementMode: subscription.enforcementMode,
        currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null,
        customExpiry: Boolean(input.currentPeriodEnd),
      },
    });
    return subscription;
  },

  async updateSubscription(
    admin: PlatformAdmin,
    subscriptionId: string,
    rawInput: UpdateSubscriptionInput,
  ) {
    const input = updateSubscriptionSchema.parse(rawInput);
    const existing = await prisma.subscription.findUnique({ where: { id: subscriptionId } });
    if (!existing) throw AppError.notFound("Subscription not found");
    // Phase D: manual status changes stamp the lifecycle clock so
    // the sweep's READ_ONLY → SUSPENDED timing stays honest; entering
    // PAST_DUE manually starts a fresh 7-day grace.
    const statusChanged = input.status !== undefined && input.status !== existing.status;
    const updated = await prisma.subscription.update({
      where: { id: subscriptionId },
      data: {
        status: input.status,
        ...(statusChanged
          ? {
              statusChangedAt: new Date(),
              graceEndsAt:
                input.status === "PAST_DUE"
                  ? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
                  : input.status === "ACTIVE"
                    ? null
                    : undefined,
            }
          : {}),
        enforcementMode: input.enforcementMode,
        currentPeriodEnd:
          input.currentPeriodEnd === undefined
            ? undefined
            : input.currentPeriodEnd === null
              ? null
              : new Date(input.currentPeriodEnd),
      },
    });
    await logPlatformAction(admin, "subscription.updated", {
      targetType: "subscription",
      targetId: subscriptionId,
      metadata: {
        organizationId: existing.organizationId,
        status: updated.status,
        enforcementMode: updated.enforcementMode,
        currentPeriodEnd: updated.currentPeriodEnd?.toISOString() ?? null,
        previousPeriodEnd: existing.currentPeriodEnd?.toISOString() ?? null,
      },
    });
    return updated;
  },

  async createOverride(admin: PlatformAdmin, rawInput: CreateEntitlementOverrideInput) {
    const input = createEntitlementOverrideSchema.parse(rawInput);
    if (!isEntitlementKey(input.key)) {
      throw AppError.badRequest(`Unknown entitlement key: ${input.key}`);
    }
    assertEntitlementEntries({ [input.key]: input.value });
    const organization = await prisma.organization.findUnique({
      where: { id: input.organizationId },
      select: { id: true, name: true },
    });
    if (!organization) throw AppError.notFound("Organization not found");
    if (input.workspaceId) {
      const workspace = await prisma.workspace.findFirst({
        where: { id: input.workspaceId, organizationId: organization.id },
        select: { id: true },
      });
      if (!workspace) {
        throw AppError.badRequest("Workspace does not belong to this organization");
      }
    }
    const override = await prisma.entitlementOverride.create({
      data: {
        organizationId: organization.id,
        workspaceId: input.workspaceId ?? null,
        key: input.key,
        value: normalizeEntitlementValue(
          input.key as EntitlementKey,
          input.value,
        ) as Prisma.InputJsonValue,
        reason: input.reason,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        createdByAdminId: admin.id,
      },
    });
    await logPlatformAction(admin, "entitlement.override_created", {
      targetType: "organization",
      targetId: organization.id,
      metadata: {
        organizationName: organization.name,
        key: input.key,
        value: input.value,
        reason: input.reason,
        workspaceId: input.workspaceId ?? null,
        expiresAt: input.expiresAt ?? null,
      },
    });
    return override;
  },

  async deleteOverride(admin: PlatformAdmin, overrideId: string) {
    const override = await prisma.entitlementOverride.findUnique({
      where: { id: overrideId },
    });
    if (!override) throw AppError.notFound("Override not found");
    await prisma.entitlementOverride.delete({ where: { id: overrideId } });
    await logPlatformAction(admin, "entitlement.override_deleted", {
      targetType: "organization",
      targetId: override.organizationId,
      metadata: { key: override.key, reason: override.reason },
    });
    return { id: overrideId, deleted: true };
  },

  /**
   * Usage report page: organizations (20/page) with plan, effective
   * entitlements and current usage — computed batched for the page
   * only. Filters that suit usage: search (name/slug), plan,
   * subscription status, and usage health (near limit >=80%, over
   * limit, no plan). Sort: newest/oldest/name in the database;
   * highest-usage-% and the health filter need computed usage, so
   * they run over a bounded candidate set (ids matching the DB
   * filters, capped at 1,000) with the same batched queries —
   * query count stays fixed; `healthCapped` reports honestly if
   * the candidate set was truncated.
   */
  async usageReportPage(input: {
    search?: string;
    sort?: AdminSort;
    plan?: string;
    status?: string;
    health?: string;
    page?: number;
    pageSize?: number;
  }) {
    const pageSize = clampPageSize(input.pageSize);
    const search = normalizeAdminSearch(input.search);
    const plan = input.plan ?? "ALL";
    const status = input.status ?? "ALL";
    const health = input.health ?? "ALL";
    const sort = input.sort ?? "newest";
    const subscriptionFilters: Prisma.OrganizationWhereInput[] = [];
    if (plan === "NO_PLAN") {
      subscriptionFilters.push({
        subscriptions: { none: { status: { not: "CANCELLED" as const } } },
      });
    } else if (plan !== "ALL") {
      subscriptionFilters.push({
        subscriptions: {
          some: { status: { not: "CANCELLED" as const }, plan: { name: plan } },
        },
      });
    }
    if (status === "NO_PLAN") {
      subscriptionFilters.push({
        subscriptions: { none: { status: { not: "CANCELLED" as const } } },
      });
    } else if (status !== "ALL") {
      subscriptionFilters.push({
        subscriptions: {
          some: {
            status: status as Prisma.EnumSubscriptionStatusFilter["equals"],
          },
        },
      });
    }
    const matchedOrgIds = search
      ? await matchingOrganizationIdsByName(search)
      : null;
    const where: Prisma.OrganizationWhereInput = {
      deletedAt: null,
      ...(search
        ? matchedOrgIds
          ? { id: { in: matchedOrgIds } }
          : {
              OR: [
                { name: { contains: search, mode: "insensitive" as const } },
                { slug: { contains: search, mode: "insensitive" as const } },
              ],
            }
        : {}),
      ...(subscriptionFilters.length > 0 ? { AND: subscriptionFilters } : {}),
    };
    const orderBy: Prisma.OrganizationOrderByWithRelationInput[] =
      sort === "oldest"
        ? [{ createdAt: "asc" }, { id: "asc" }]
        : sort === "name_asc"
          ? [{ name: "asc" }, { id: "asc" }]
          : sort === "name_desc"
            ? [{ name: "desc" }, { id: "desc" }]
            : [{ createdAt: "desc" }, { id: "desc" }];

    const planRows = await prisma.plan.findMany({
      select: { name: true },
      distinct: ["name"],
      orderBy: { name: "asc" },
    });
    const plans = planRows.map((row) => row.name);

    type OrgRow = { id: string; name: string; slug: string };
    const buildItems = async (organizations: OrgRow[]) => {
      const organizationIds = organizations.map((o) => o.id);
      const [effectiveByOrg, usageByOrg] = await Promise.all([
        getEffectiveEntitlementsForOrganizations(organizationIds),
        getOrganizationUsageForOrganizations(organizationIds),
      ]);
      return organizations.map((organization) => {
        const effective = effectiveByOrg.get(organization.id);
        const usage = usageByOrg.get(organization.id);
        let maxUsagePercent = 0;
        for (const key of QUANTITY_KEYS) {
          const limit = effective?.values[key];
          const used = usage?.byKey[key];
          if (typeof limit === "number" && typeof used === "number") {
            const percent = limit > 0 ? (used / limit) * 100 : used > 0 ? 999 : 0;
            if (percent > maxUsagePercent) maxUsagePercent = percent;
          }
        }
        return {
          organization,
          effective,
          usage,
          maxUsagePercent: Math.round(maxUsagePercent),
          health: !effective?.plan
            ? ("NO_PLAN" as const)
            : maxUsagePercent > 100
              ? ("OVER" as const)
              : maxUsagePercent >= 80
                ? ("NEAR" as const)
                : ("OK" as const),
        };
      });
    };

    const needsComputed = health !== "ALL" || sort === "usage_desc";
    if (!needsComputed) {
      const total = await prisma.organization.count({ where });
      const { page, totalPages, skip } = resolvePage(total, input.page, pageSize);
      const organizations = await prisma.organization.findMany({
        where,
        orderBy,
        skip,
        take: pageSize,
        select: { id: true, name: true, slug: true },
      });
      return {
        items: await buildItems(organizations),
        total,
        page,
        pageSize,
        totalPages,
        plans,
        healthCapped: false,
      };
    }

    const CAP = 1000;
    const candidates = await prisma.organization.findMany({
      where,
      orderBy,
      take: CAP + 1,
      select: { id: true, name: true, slug: true },
    });
    const healthCapped = candidates.length > CAP;
    const computed = await buildItems(candidates.slice(0, CAP));
    const filtered =
      health === "ALL" ? computed : computed.filter((item) => item.health === health);
    if (sort === "usage_desc") {
      filtered.sort(
        (a, b) =>
          b.maxUsagePercent - a.maxUsagePercent ||
          a.organization.name.localeCompare(b.organization.name) ||
          a.organization.id.localeCompare(b.organization.id),
      );
    }
    const total = filtered.length;
    const { page, totalPages, skip } = resolvePage(total, input.page, pageSize);
    return {
      items: filtered.slice(skip, skip + pageSize),
      total,
      page,
      pageSize,
      totalPages,
      plans,
      healthCapped,
    };
  },

  /**
   * Table summaries page for /admin/subscriptions: current
   * subscription plus seat/channel usage vs effective limits.
   * Usage/entitlements are batched and scoped to the page's
   * organizations.
   */
  async listSubscriptionSummariesPage(input: {
    search?: string;
    status?: string;
    page?: number;
    pageSize?: number;
  }) {
    const pageResult = await this.listSubscriptionsPage(input);
    const organizationIds = pageResult.items.map((row) => row.organization.id);
    const [effectiveByOrg, usageByOrg] = await Promise.all([
      getEffectiveEntitlementsForOrganizations(organizationIds),
      getOrganizationUsageForOrganizations(organizationIds),
    ]);
    return {
      ...pageResult,
      items: pageResult.items.map((row) => {
        const effective = effectiveByOrg.get(row.organization.id);
        const usage = usageByOrg.get(row.organization.id);
        return {
          ...row,
          usageSummary: {
            seats: usage?.byKey["members.max"] ?? 0,
            seatsLimit: effective?.values["members.max"] ?? null,
            channels: usage?.byKey["channels.max"] ?? 0,
            channelsLimit: effective?.values["channels.max"] ?? null,
          },
        };
      }),
    };
  },

  /**
   * Everything the subscription detail page shows for one
   * organization: current row, effective entitlements + usage,
   * and subscription history.
   */
  async subscriptionDetail(organizationId: string) {
    const organization = await prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, name: true, slug: true, createdAt: true, deletedAt: true },
    });
    if (!organization || organization.deletedAt) return null;
    const [rows, effective, usage, history, historyTotal] = await Promise.all([
      // Direct fetch for THIS organization — never the whole list.
      subscriptionRowsForOrganizations([
        { id: organization.id, name: organization.name, slug: organization.slug },
      ]),
      getEffectiveEntitlements(organizationId),
      getOrganizationUsage(organizationId),
      // Newest 100 periods; historyTotal carries the true count so
      // a long-lived organization's history never loads whole.
      prisma.subscription.findMany({
        where: { organizationId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 100,
        select: {
          id: true,
          status: true,
          billingInterval: true,
          enforcementMode: true,
          currentPeriodStart: true,
          currentPeriodEnd: true,
          createdAt: true,
          plan: { select: { id: true, code: true, version: true, name: true } },
        },
      }),
      prisma.subscription.count({ where: { organizationId } }),
    ]);
    const row = rows.find((r) => r.organization.id === organizationId) ?? null;
    return { organization, row, effective, usage, history, historyTotal };
  },

  /** Current subscription + effective entitlements for one organization. */
  async organizationEntitlements(organizationId: string, workspaceId?: string) {
    const [effective, usage] = await Promise.all([
      getEffectiveEntitlements(organizationId, workspaceId),
      getOrganizationUsage(organizationId),
    ]);
    return { effective, usage };
  },

  /**
   * Customer Subscription page data: current subscription +
   * effective entitlements + usage, the public published plans
   * (latest version per code), and the current plan's own prices
   * (the current plan may be non-public, so its price cannot come
   * from the public list). Plans are admin-created and bounded;
   * no subscriber data is loaded.
   */
  async customerSubscription(organizationId: string, workspaceId?: string) {
    const [effective, usage, publicPlanRows] = await Promise.all([
      getEffectiveEntitlements(organizationId, workspaceId),
      getOrganizationUsage(organizationId),
      prisma.plan.findMany({
        where: { status: "PUBLISHED", isPublic: true },
        orderBy: [{ sortOrder: "asc" }, { code: "asc" }, { version: "desc" }],
        select: {
          id: true,
          code: true,
          name: true,
          description: true,
          prices: {
            orderBy: { interval: "asc" },
            select: { interval: true, currency: true, amount: true, compareAtAmount: true },
          },
          entitlements: { select: { key: true, value: true } },
        },
      }),
    ]);
    // Latest published version per code only.
    const seenCodes = new Set<string>();
    const publicPlans = publicPlanRows
      .filter((plan) => {
        if (seenCodes.has(plan.code)) return false;
        seenCodes.add(plan.code);
        return true;
      })
      .map((plan) => ({
        id: plan.id,
        code: plan.code,
        name: plan.name,
        description: plan.description,
        prices: plan.prices,
        entitlements: Object.fromEntries(
          plan.entitlements
            .filter((e) => isEntitlementKey(e.key))
            .map((e) => [e.key, normalizeEntitlementValue(e.key as EntitlementKey, e.value)]),
        ) as Partial<Record<EntitlementKey, number | boolean | null>>,
      }));
    const currentPrices = effective.plan
      ? await prisma.planPrice.findMany({
          where: { planId: effective.plan.id },
          orderBy: { interval: "asc" },
          select: { interval: true, currency: true, amount: true, compareAtAmount: true },
        })
      : [];
    return { effective, usage, publicPlans, currentPrices };
  },

  getCurrentSubscription,
};
