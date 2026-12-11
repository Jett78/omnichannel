import {
  ENTITLEMENT_KEYS,
  ENTITLEMENT_REGISTRY,
  getCurrentSubscription,
  getEffectiveEntitlements,
  getOrganizationUsage,
  isEntitlementKey,
  normalizeEntitlementValue,
  type EntitlementKey,
} from "@/lib/entitlements";
import { AppError } from "@/lib/errors";
import { logPlatformAction, type PlatformAdmin } from "@/lib/platform-admin";
import { prisma } from "@/lib/prisma";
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
 *  - PUBLISHED plans are immutable; change = clone to a new version.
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

export const platformPlansService = {
  async listPlans() {
    const plans = await prisma.plan.findMany({
      orderBy: [{ sortOrder: "asc" }, { code: "asc" }, { version: "desc" }],
      include: {
        prices: { orderBy: { interval: "asc" } },
        entitlements: true,
        subscriptions: {
          where: { status: { not: "CANCELLED" } },
          select: { id: true },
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
      trialDays: plan.trialDays,
      isPublic: plan.isPublic,
      sortOrder: plan.sortOrder,
      prices: plan.prices.map((p) => ({
        interval: p.interval,
        currency: p.currency,
        amount: p.amount,
        compareAtAmount: p.compareAtAmount,
      })),
      entitlements: Object.fromEntries(
        plan.entitlements.map((e) => [e.key, e.value]),
      ) as Record<string, unknown>,
      subscriberCount: plan.subscriptions.length,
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
    const latest = await prisma.plan.findFirst({
      where: { code: input.code },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    const version = (latest?.version ?? 0) + 1;

    let entitlements: { key: string; value: Prisma.InputJsonValue }[] = ENTITLEMENT_KEYS.map(
      (key) => ({ key, value: ENTITLEMENT_REGISTRY[key].default as Prisma.InputJsonValue }),
    );
    let prices: { interval: "MONTH" | "YEAR"; amount: number; compareAtAmount: number | null }[] =
      [
        { interval: "YEAR", amount: 0, compareAtAmount: null },
        { interval: "MONTH", amount: 0, compareAtAmount: null },
      ];

    if (input.cloneFromPlanId) {
      const source = await planWithCounts(input.cloneFromPlanId);
      if (!source) throw AppError.badRequest("Plan to clone from does not exist");
      entitlements = source.entitlements.map((e) => ({
        key: e.key,
        value: e.value as Prisma.InputJsonValue,
      }));
      prices = source.prices.map((p) => ({
        interval: p.interval,
        amount: p.amount,
        compareAtAmount: p.compareAtAmount,
      }));
    }

    const plan = await prisma.plan.create({
      data: {
        code: input.code,
        version,
        name: input.name,
        description: input.description ?? null,
        status: "DRAFT",
        trialDays: input.trialDays,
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

  /** Edit a DRAFT plan. Published/archived plans are immutable. */
  async updatePlan(admin: PlatformAdmin, planId: string, rawInput: UpdatePlanInput) {
    const input = updatePlanSchema.parse(rawInput);
    const plan = await prisma.plan.findUnique({ where: { id: planId } });
    if (!plan) throw AppError.notFound("Plan not found");
    if (plan.status !== "DRAFT") {
      throw AppError.badRequest(
        `Plan ${plan.code} v${plan.version} is ${plan.status} and immutable — clone it to a new version to change it`,
      );
    }
    if (input.entitlements) assertEntitlementEntries(input.entitlements);

    await prisma.$transaction(async (tx) => {
      await tx.plan.update({
        where: { id: planId },
        data: {
          name: input.name,
          description: input.description,
          trialDays: input.trialDays,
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
    await logPlatformAction(admin, "plan.updated", {
      targetType: "plan",
      targetId: planId,
      metadata: { code: plan.code, version: plan.version },
    });
    return planWithCounts(planId);
  },

  async setPlanStatus(admin: PlatformAdmin, planId: string, status: "PUBLISHED" | "ARCHIVED") {
    const plan = await prisma.plan.findUnique({ where: { id: planId } });
    if (!plan) throw AppError.notFound("Plan not found");
    if (status === "PUBLISHED" && plan.status !== "DRAFT") {
      throw AppError.badRequest(`Only a DRAFT plan can be published (this one is ${plan.status})`);
    }
    if (status === "ARCHIVED" && plan.status === "ARCHIVED") {
      return plan;
    }
    const updated = await prisma.plan.update({ where: { id: planId }, data: { status } });
    await logPlatformAction(
      admin,
      status === "PUBLISHED" ? "plan.published" : "plan.archived",
      {
        targetType: "plan",
        targetId: planId,
        metadata: { code: plan.code, version: plan.version, name: plan.name },
      },
    );
    return updated;
  },

  async listSubscriptions() {
    const [organizations, subscriptions] = await Promise.all([
      prisma.organization.findMany({
        orderBy: { createdAt: "asc" },
        select: { id: true, name: true, slug: true },
      }),
      prisma.subscription.findMany({
        where: { status: { not: "CANCELLED" } },
        orderBy: { createdAt: "desc" },
        include: {
          plan: { select: { id: true, code: true, version: true, name: true } },
          addons: true,
        },
      }),
    ]);
    const currentByOrg = new Map(subscriptions.map((s) => [s.organizationId, s]));
    const overrides = await prisma.entitlementOverride.findMany({
      orderBy: { createdAt: "desc" },
    });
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
              trialEndsAt: subscription.trialEndsAt,
              cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
              pendingPlanId: subscription.pendingPlanId,
              pendingInterval: subscription.pendingInterval,
              addons: subscription.addons.map((a) => ({ key: a.key, quantity: a.quantity })),
            }
          : null,
        overrides: overrides
          .filter((o) => o.organizationId === organization.id)
          .map((o) => ({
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
  },

  /**
   * Assign (or change) an organization's plan. The previous current
   * subscription is CANCELLED and a new row created, preserving
   * history. Trial: startTrial uses the plan's trialDays unless an
   * explicit trialEndsAt is given.
   */
  async assignSubscription(admin: PlatformAdmin, rawInput: AssignSubscriptionInput) {
    const input = assignSubscriptionSchema.parse(rawInput);
    const [organization, plan] = await Promise.all([
      prisma.organization.findUnique({
        where: { id: input.organizationId },
        select: { id: true, name: true },
      }),
      prisma.plan.findUnique({ where: { id: input.planId } }),
    ]);
    if (!organization) throw AppError.notFound("Organization not found");
    if (!plan) throw AppError.badRequest("Plan does not exist");
    if (plan.status !== "PUBLISHED") {
      throw AppError.badRequest(
        `Plan ${plan.code} v${plan.version} is ${plan.status} — only PUBLISHED plans can be assigned`,
      );
    }

    const now = new Date();
    const trialEndsAt = input.startTrial
      ? input.trialEndsAt
        ? new Date(input.trialEndsAt)
        : new Date(now.getTime() + plan.trialDays * 24 * 60 * 60 * 1000)
      : null;
    const periodEnd = input.currentPeriodEnd
      ? new Date(input.currentPeriodEnd)
      : trialEndsAt ??
        new Date(
          now.getTime() +
            (input.billingInterval === "YEAR" ? 365 : 30) * 24 * 60 * 60 * 1000,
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
          status: input.startTrial ? "TRIALING" : "ACTIVE",
          billingInterval: input.billingInterval,
          enforcementMode: input.enforcementMode,
          currentPeriodStart: now,
          currentPeriodEnd: periodEnd,
          trialEndsAt,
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
                  : input.status === "ACTIVE" || input.status === "TRIALING"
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
        trialEndsAt:
          input.trialEndsAt === undefined
            ? undefined
            : input.trialEndsAt === null
              ? null
              : new Date(input.trialEndsAt),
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
   * Shadow report: every organization with its plan, effective
   * entitlements and current usage. Over-limit is highlighted by the
   * UI — nothing is blocked in Phase C.
   */
  async usageReport() {
    const organizations = await prisma.organization.findMany({
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, slug: true },
    });
    return Promise.all(
      organizations.map(async (organization) => {
        const [effective, usage] = await Promise.all([
          getEffectiveEntitlements(organization.id),
          getOrganizationUsage(organization.id),
        ]);
        return { organization, effective, usage };
      }),
    );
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
