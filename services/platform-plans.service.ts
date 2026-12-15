import { clampPageSize, resolvePage } from "@/lib/admin-list";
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
  subscriptionAddonSchema,
  updatePlanSchema,
  updateSubscriptionSchema,
  type AssignSubscriptionInput,
  type CreateEntitlementOverrideInput,
  type CreatePlanInput,
  type SubscriptionAddonInput,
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
 *    PlanEntitlement rows live); price edits apply from the next
 *    invoice/quote (billing reads PlanPrice at invoice creation —
 *    already-issued invoices and paid periods never change).
 *    Clone-to-new-version remains available for staged changes.
 *  - Delete: a plan with any subscription/billing history is
 *    ARCHIVED instead of hard-deleted (hidden, unassignable,
 *    existing subscribers unaffected). Zero-history plans hard-delete.
 *    The Internal plan can be edited but never archived/deleted.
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
      include: {
        plan: { select: { id: true, code: true, version: true, name: true } },
        addons: true,
      },
    }),
    prisma.entitlementOverride.findMany({
      where: { organizationId: { in: organizationIds } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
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
            cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
            pendingPlanId: subscription.pendingPlanId,
            pendingInterval: subscription.pendingInterval,
            addons: subscription.addons.map((a) => ({ key: a.key, quantity: a.quantity })),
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
    const plans = await prisma.plan.findMany({
      orderBy: [{ sortOrder: "asc" }, { code: "asc" }, { version: "desc" }],
      include: {
        prices: { orderBy: { interval: "asc" } },
        entitlements: true,
        subscriptions: {
          // Subscriber count excludes soft-deleted organizations;
          // the _count history below still includes them (delete guard).
          where: { status: { not: "CANCELLED" }, organization: { deletedAt: null } },
          select: { id: true },
        },
        _count: {
          select: {
            subscriptions: true,
            pendingSubscriptions: true,
            billingRequests: true,
            invoiceTargets: true,
          },
        },
      },
    });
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
      subscriberCount: plan.subscriptions.length,
      /** All subscription rows ever (incl. cancelled) — delete guard. */
      totalSubscriptionCount: plan._count.subscriptions,
      /** Any history referencing this plan blocks hard delete. */
      historyCount:
        plan._count.subscriptions +
        plan._count.pendingSubscriptions +
        plan._count.billingRequests +
        plan._count.invoiceTargets,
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
    const code = isNewVersion && cloneSource
      ? cloneSource.code
      : await uniquePlanCode(prisma, planCodeBase(input.name));
    const version = isNewVersion
      ? ((await prisma.plan.findFirst({
          where: { code },
          orderBy: { version: "desc" },
          select: { version: true },
        }))?.version ?? 0) + 1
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
   * current subscribers immediately; price changes apply from the
   * next invoice/quote. Audit metadata lists the changed fields.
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
      if (input.name !== undefined && input.name !== plan.name && plan.code !== "internal") {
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
    if (status === "ARCHIVED" && plan.code === "internal") {
      throw AppError.badRequest("The Internal plan cannot be archived or deleted");
    }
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
   * (current or historical), pending plan change, billing request
   * or invoice target is ARCHIVED instead: hidden from assignment,
   * existing subscribers keep working on it. Internal is protected.
   */
  async deletePlan(admin: PlatformAdmin, planId: string) {
    const plan = await prisma.plan.findUnique({
      where: { id: planId },
      include: {
        _count: {
          select: {
            subscriptions: true,
            pendingSubscriptions: true,
            billingRequests: true,
            invoiceTargets: true,
          },
        },
      },
    });
    if (!plan) throw AppError.notFound("Plan not found");
    if (plan.code === "internal") {
      throw AppError.badRequest("The Internal plan cannot be archived or deleted");
    }
    const historyCount =
      plan._count.subscriptions +
      plan._count.pendingSubscriptions +
      plan._count.billingRequests +
      plan._count.invoiceTargets;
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
          pendingSubscriptions: plan._count.pendingSubscriptions,
          billingRequests: plan._count.billingRequests,
          invoiceTargets: plan._count.invoiceTargets,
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
    const search = input.search?.trim();
    const status = input.status ?? "ALL";
    const where: Prisma.OrganizationWhereInput = {
      deletedAt: null,
      ...(search
        ? {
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
        cancelAtPeriodEnd: input.cancelAtPeriodEnd,
      },
    });
    await logPlatformAction(admin, "subscription.updated", {
      targetType: "subscription",
      targetId: subscriptionId,
      metadata: {
        organizationId: existing.organizationId,
        status: updated.status,
        enforcementMode: updated.enforcementMode,
      },
    });
    return updated;
  },

  /** Set (or clear with quantity 0) an add-on quantity on a subscription. */
  async setSubscriptionAddon(
    admin: PlatformAdmin,
    subscriptionId: string,
    rawInput: SubscriptionAddonInput,
  ) {
    const input = subscriptionAddonSchema.parse(rawInput);
    if (!isEntitlementKey(input.key)) {
      throw AppError.badRequest(`Unknown entitlement key: ${input.key}`);
    }
    if (ENTITLEMENT_REGISTRY[input.key].kind !== "quantity") {
      throw AppError.badRequest("Add-ons only apply to quantity entitlements");
    }
    const subscription = await prisma.subscription.findUnique({
      where: { id: subscriptionId },
      select: { id: true, organizationId: true },
    });
    if (!subscription) throw AppError.notFound("Subscription not found");

    if (input.quantity === 0) {
      await prisma.subscriptionAddon.deleteMany({
        where: { subscriptionId, key: input.key },
      });
    } else {
      await prisma.subscriptionAddon.upsert({
        where: { subscriptionId_key: { subscriptionId, key: input.key } },
        update: { quantity: input.quantity },
        create: { subscriptionId, key: input.key, quantity: input.quantity },
      });
    }
    await logPlatformAction(admin, "subscription.addon_set", {
      targetType: "subscription",
      targetId: subscriptionId,
      metadata: {
        organizationId: subscription.organizationId,
        key: input.key,
        quantity: input.quantity,
      },
    });
    return { subscriptionId, key: input.key, quantity: input.quantity };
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
   * Usage report page: organizations (20/page, search by name/slug)
   * with plan, effective entitlements and current usage — computed
   * batched for the page's organizations only.
   */
  async usageReportPage(input: { search?: string; page?: number; pageSize?: number }) {
    const pageSize = clampPageSize(input.pageSize);
    const search = input.search?.trim();
    const where: Prisma.OrganizationWhereInput = {
      deletedAt: null,
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: "insensitive" as const } },
              { slug: { contains: search, mode: "insensitive" as const } },
            ],
          }
        : {}),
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
    const organizationIds = organizations.map((o) => o.id);
    const [effectiveByOrg, usageByOrg] = await Promise.all([
      getEffectiveEntitlementsForOrganizations(organizationIds),
      getOrganizationUsageForOrganizations(organizationIds),
    ]);
    return {
      items: organizations.map((organization) => ({
        organization,
        effective: effectiveByOrg.get(organization.id),
        usage: usageByOrg.get(organization.id),
      })),
      total,
      page,
      pageSize,
      totalPages,
    };
  },

  /**
   * Table summaries page for /admin/subscriptions: current
   * subscription plus seat/channel usage vs effective limits and
   * open-invoice state. Usage/entitlements/invoice aggregates are
   * batched and scoped to the page's organizations.
   */
  async listSubscriptionSummariesPage(input: {
    search?: string;
    status?: string;
    page?: number;
    pageSize?: number;
  }) {
    const pageResult = await this.listSubscriptionsPage(input);
    const organizationIds = pageResult.items.map((row) => row.organization.id);
    const [effectiveByOrg, usageByOrg, openInvoices] = await Promise.all([
      getEffectiveEntitlementsForOrganizations(organizationIds),
      getOrganizationUsageForOrganizations(organizationIds),
      prisma.invoice.groupBy({
        by: ["organizationId"],
        where: { status: "OPEN", organizationId: { in: organizationIds } },
        _count: { _all: true },
        _sum: { total: true },
      }),
    ]);
    const openByOrg = new Map(openInvoices.map((row) => [row.organizationId, row]));
    return {
      ...pageResult,
      items: pageResult.items.map((row) => {
        const effective = effectiveByOrg.get(row.organization.id);
        const usage = usageByOrg.get(row.organization.id);
        const open = openByOrg.get(row.organization.id);
        return {
          ...row,
          usageSummary: {
            seats: usage?.byKey["members.max"] ?? 0,
            seatsLimit: effective?.values["members.max"] ?? null,
            channels: usage?.byKey["channels.max"] ?? 0,
            channelsLimit: effective?.values["channels.max"] ?? null,
          },
          openInvoiceCount: open?._count._all ?? 0,
          openInvoiceTotal: open?._sum.total ?? 0,
        };
      }),
    };
  },

  /**
   * Everything the subscription detail page shows for one
   * organization: current row, effective entitlements + usage,
   * subscription history, recent invoices and payments.
   */
  async subscriptionDetail(organizationId: string) {
    const organization = await prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, name: true, slug: true, createdAt: true, deletedAt: true },
    });
    if (!organization || organization.deletedAt) return null;
    const [rows, effective, usage, history, invoices, payments] = await Promise.all([
      // Direct fetch for THIS organization — never the whole list.
      subscriptionRowsForOrganizations([
        { id: organization.id, name: organization.name, slug: organization.slug },
      ]),
      getEffectiveEntitlements(organizationId),
      getOrganizationUsage(organizationId),
      prisma.subscription.findMany({
        where: { organizationId },
        orderBy: { createdAt: "desc" },
        include: { plan: { select: { id: true, code: true, version: true, name: true } } },
      }),
      prisma.invoice.findMany({
        where: { organizationId },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: {
          id: true,
          number: true,
          status: true,
          kind: true,
          total: true,
          currency: true,
          issuedAt: true,
          dueAt: true,
          paidAt: true,
          createdAt: true,
        },
      }),
      prisma.payment.findMany({
        where: { organizationId },
        orderBy: { paidAt: "desc" },
        take: 10,
        select: {
          id: true,
          amount: true,
          currency: true,
          method: true,
          status: true,
          providerRef: true,
          paidAt: true,
          invoice: { select: { number: true } },
        },
      }),
    ]);
    const row = rows.find((r) => r.organization.id === organizationId) ?? null;
    return { organization, row, effective, usage, history, invoices, payments };
  },

  /** Current subscription + effective entitlements for one organization. */
  async organizationEntitlements(organizationId: string, workspaceId?: string) {
    const [effective, usage] = await Promise.all([
      getEffectiveEntitlements(organizationId, workspaceId),
      getOrganizationUsage(organizationId),
    ]);
    return { effective, usage };
  },

  getCurrentSubscription,
};
