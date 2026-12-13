import { getCurrentSubscription } from "@/lib/entitlements";
import { getEnv } from "@/lib/env";
import { AppError } from "@/lib/errors";
import {
  sendBillingRequestDecisionEmail,
  sendBillingRequestEmail,
  sendInvoiceEmail,
  sendInvoiceReminderEmail,
  sendPaymentReceivedEmail,
  sendPlanChangedEmail,
} from "@/lib/mail";
import type { PlatformAdmin } from "@/lib/platform-admin";
import { prisma } from "@/lib/prisma";
import {
  createInvoiceSchema,
  createUpgradeRequestSchema,
  generateRenewalInvoiceSchema,
  planChangeQuoteSchema,
  recordPaymentSchema,
  type CreateInvoiceInput,
  type CreateUpgradeRequestInput,
  type GenerateRenewalInvoiceInput,
  type PlanChangeQuoteInput,
  type RecordPaymentInput,
} from "@/lib/validations";
import type { BillingInterval, Prisma } from "@/generated/prisma/client";

/**
 * Manual billing (Phase E) — invoices, recorded payments, proration,
 * scheduled downgrades, upgrade requests, dunning.
 *
 * There is NO payment gateway: customers pay Nepal Tech offline
 * (bank transfer / cash) and the superadmin records the payment.
 * A future Khalti/eSewa/Stripe webhook plugs in by creating a
 * Payment row (method KHALTI/ESEWA/STRIPE, providerRef = gateway
 * transaction id, status from the gateway) and calling
 * recordPayment's apply path — see applyPaidInvoice below. Nothing
 * here pretends a gateway exists.
 *
 * Rules:
 *  - Money is whole NPR integers; totals are computed server-side.
 *  - Partial payments keep the invoice OPEN and do NOT extend the
 *    subscription; extension/plan-switch happens only when the
 *    invoice is fully paid.
 *  - Paying early extends from the previous period end, not the
 *    payment date (no paid days are lost). Converting a trial
 *    starts the paid period at payment time.
 *  - Upgrades apply immediately on payment of a proration invoice;
 *    downgrades are scheduled (pendingPlanId) and applied by the
 *    lifecycle sweep at period end with a fresh renewal invoice.
 *  - Every mutation is audit-logged (PlatformAuditLog).
 */

type Tx = Prisma.TransactionClient;
type Actor = PlatformAdmin | null; // null = system (lifecycle sweep)

const DAY_MS = 24 * 60 * 60 * 1000;

/** Calendar-correct interval addition (Jan 31 + 1 month → Feb 28). */
export function addBillingInterval(date: Date, interval: BillingInterval): Date {
  const months = interval === "YEAR" ? 12 : 1;
  const result = new Date(date);
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

async function audit(
  actor: Actor,
  action: string,
  targetType: string,
  targetId: string,
  metadata: Prisma.InputJsonValue,
): Promise<void> {
  await prisma.platformAuditLog.create({
    data: {
      actorId: actor?.id ?? null,
      actorEmail: actor?.email ?? "system:lifecycle",
      action,
      targetType,
      targetId,
      metadata,
    },
  });
}

async function organizationOwners(
  organizationId: string,
): Promise<{ email: string; name: string }[]> {
  const owners = await prisma.workspaceMember.findMany({
    where: { workspace: { organizationId }, role: "OWNER" },
    select: { user: { select: { email: true, name: true } } },
    distinct: ["userId"],
  });
  return owners.map((o) => o.user);
}

/** Best-effort owner email — billing state never depends on mail. */
async function emailOwners(
  organizationId: string,
  send: (email: string) => Promise<void>,
): Promise<void> {
  try {
    for (const owner of await organizationOwners(organizationId)) {
      try {
        await send(owner.email);
      } catch (error) {
        console.error(
          `[billing] email to ${owner.email} failed:`,
          error instanceof Error ? error.message : error,
        );
      }
    }
  } catch (error) {
    console.error(
      "[billing] owner lookup for email failed:",
      error instanceof Error ? error.message : error,
    );
  }
}

async function customerInvoiceUrl(
  organizationId: string,
  invoiceId: string,
): Promise<string | null> {
  const workspace = await prisma.workspace.findFirst({
    where: { organizationId },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (!workspace) return null;
  return `${getEnv().APP_URL.replace(/\/$/, "")}/settings/invoices/${invoiceId}`;
}

async function planPrice(
  client: Tx | typeof prisma,
  planId: string,
  interval: BillingInterval,
): Promise<number> {
  const price = await client.planPrice.findUnique({
    where: { planId_currency_interval: { planId, currency: "NPR", interval } },
    select: { amount: true },
  });
  if (!price) {
    throw AppError.badRequest(`Plan has no NPR ${interval} price configured`);
  }
  return price.amount;
}

/**
 * INV-<year>-<seq>. Serialized per year with a transaction advisory
 * lock so concurrent invoice creation cannot pick the same sequence;
 * the unique constraint is the backstop.
 */
async function nextInvoiceNumber(tx: Tx, now: Date): Promise<string> {
  const year = now.getUTCFullYear();
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`invoice-number-${year}`}))`;
  const count = await tx.invoice.count({
    where: { number: { startsWith: `INV-${year}-` } },
  });
  return `INV-${year}-${String(count + 1).padStart(4, "0")}`;
}

interface CreateInvoiceArgs {
  organizationId: string;
  subscriptionId?: string | null;
  kind?: "manual" | "renewal" | "upgrade";
  targetPlanId?: string | null;
  targetInterval?: BillingInterval | null;
  lineItems: { description: string; quantity: number; unitAmount: number }[];
  taxRatePercent?: number;
  dueInDays?: number;
  notes?: string | null;
  issueImmediately?: boolean;
  createdByAdminId?: string | null;
  now?: Date;
}

async function createInvoiceTx(tx: Tx, args: CreateInvoiceArgs) {
  const now = args.now ?? new Date();
  const subtotal = args.lineItems.reduce(
    (sum, item) => sum + item.quantity * item.unitAmount,
    0,
  );
  const taxRatePercent = args.taxRatePercent ?? 0;
  const taxAmount = subtotal > 0 ? Math.round((subtotal * taxRatePercent) / 100) : 0;
  const total = subtotal + taxAmount;
  if (total < 0) {
    throw AppError.badRequest("Invoice total cannot be negative");
  }
  const issue = args.issueImmediately ?? true;
  const number = await nextInvoiceNumber(tx, now);
  return tx.invoice.create({
    data: {
      number,
      organizationId: args.organizationId,
      subscriptionId: args.subscriptionId ?? null,
      kind: args.kind ?? "manual",
      targetPlanId: args.targetPlanId ?? null,
      targetInterval: args.targetInterval ?? null,
      status: issue ? "OPEN" : "DRAFT",
      subtotal,
      taxRatePercent,
      taxAmount,
      total,
      issuedAt: issue ? now : null,
      dueAt: issue ? new Date(now.getTime() + (args.dueInDays ?? 7) * DAY_MS) : null,
      notes: args.notes ?? null,
      createdByAdminId: args.createdByAdminId ?? null,
      lineItems: {
        create: args.lineItems.map((item, index) => ({
          description: item.description,
          quantity: item.quantity,
          unitAmount: item.unitAmount,
          amount: item.quantity * item.unitAmount,
          sortOrder: index,
        })),
      },
    },
    include: { lineItems: { orderBy: { sortOrder: "asc" } } },
  });
}

const invoiceInclude = {
  lineItems: { orderBy: { sortOrder: "asc" } },
  payments: { orderBy: { createdAt: "asc" } },
  organization: { select: { id: true, name: true, slug: true } },
} satisfies Prisma.InvoiceInclude;

type InvoiceWithRelations = Prisma.InvoiceGetPayload<{ include: typeof invoiceInclude }>;

function serializeInvoice(invoice: InvoiceWithRelations) {
  const paidAmount = invoice.payments
    .filter((p) => p.status === "SUCCEEDED")
    .reduce((sum, p) => sum + p.amount, 0);
  return {
    id: invoice.id,
    number: invoice.number,
    organizationId: invoice.organizationId,
    organization: invoice.organization,
    subscriptionId: invoice.subscriptionId,
    kind: invoice.kind,
    targetPlanId: invoice.targetPlanId,
    targetInterval: invoice.targetInterval,
    status: invoice.status,
    currency: invoice.currency,
    subtotal: invoice.subtotal,
    taxRatePercent: invoice.taxRatePercent,
    taxAmount: invoice.taxAmount,
    total: invoice.total,
    paidAmount,
    balanceDue: Math.max(0, invoice.total - paidAmount),
    issuedAt: invoice.issuedAt,
    dueAt: invoice.dueAt,
    paidAt: invoice.paidAt,
    notes: invoice.notes,
    createdAt: invoice.createdAt,
    lineItems: invoice.lineItems.map((item) => ({
      id: item.id,
      description: item.description,
      quantity: item.quantity,
      unitAmount: item.unitAmount,
      amount: item.amount,
    })),
    payments: invoice.payments.map((p) => ({
      id: p.id,
      amount: p.amount,
      method: p.method,
      status: p.status,
      providerRef: p.providerRef,
      paidAt: p.paidAt,
      notes: p.notes,
      createdAt: p.createdAt,
    })),
  };
}

export type SerializedInvoice = ReturnType<typeof serializeInvoice>;

/**
 * Extend a subscription by one interval after payment.
 * Paid early (period end in the future, not trialing): the new
 * period starts at the old period end so no paid days are lost.
 * Trial conversion or lapsed period: starts now.
 */
async function extendSubscriptionTx(
  tx: Tx,
  subscription: {
    id: string;
    status: string;
    billingInterval: BillingInterval;
    currentPeriodEnd: Date | null;
  },
  now: Date,
) {
  const periodStart =
    subscription.status !== "TRIALING" &&
    subscription.currentPeriodEnd &&
    subscription.currentPeriodEnd > now
      ? subscription.currentPeriodEnd
      : now;
  const periodEnd = addBillingInterval(periodStart, subscription.billingInterval);
  return tx.subscription.update({
    where: { id: subscription.id },
    data: {
      status: "ACTIVE",
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
      trialEndsAt: null,
      graceEndsAt: null,
      statusChangedAt: now,
    },
  });
}

/**
 * Switch an organization to a new plan row (Phase C history pattern:
 * cancel previous, create new). Add-ons copy across (they belong to
 * the subscription row); org-scoped overrides are unaffected.
 */
async function switchSubscriptionPlanTx(
  tx: Tx,
  args: {
    organizationId: string;
    planId: string;
    billingInterval: BillingInterval;
    periodStart: Date;
    now: Date;
  },
) {
  const previous = await tx.subscription.findFirst({
    where: { organizationId: args.organizationId, status: { not: "CANCELLED" } },
    orderBy: { createdAt: "desc" },
    include: { addons: true },
  });
  if (previous) {
    await tx.subscription.update({
      where: { id: previous.id },
      data: { status: "CANCELLED", pendingPlanId: null, pendingInterval: null },
    });
  }
  const created = await tx.subscription.create({
    data: {
      organizationId: args.organizationId,
      planId: args.planId,
      status: "ACTIVE",
      billingInterval: args.billingInterval,
      enforcementMode: previous?.enforcementMode ?? "SHADOW",
      currentPeriodStart: args.periodStart,
      currentPeriodEnd: addBillingInterval(args.periodStart, args.billingInterval),
      trialEndsAt: null,
      graceEndsAt: null,
      statusChangedAt: args.now,
      addons: previous
        ? {
            create: previous.addons.map((a) => ({ key: a.key, quantity: a.quantity })),
          }
        : undefined,
    },
    include: { plan: { select: { id: true, code: true, name: true } } },
  });
  return { previous, created };
}

/**
 * Apply a fully-paid invoice to the subscription. This is the single
 * path a future gateway webhook must call after recording its
 * Payment row — manual and gateway payments behave identically.
 */
async function applyPaidInvoiceTx(
  tx: Tx,
  invoice: {
    id: string;
    organizationId: string;
    subscriptionId: string | null;
    kind: string;
    targetPlanId: string | null;
    targetInterval: BillingInterval | null;
  },
  now: Date,
): Promise<{ subscriptionId: string | null; periodEnd: Date | null; planName: string | null }> {
  if (invoice.kind === "upgrade" && invoice.targetPlanId) {
    const { created } = await switchSubscriptionPlanTx(tx, {
      organizationId: invoice.organizationId,
      planId: invoice.targetPlanId,
      billingInterval: invoice.targetInterval ?? "YEAR",
      periodStart: now,
      now,
    });
    return {
      subscriptionId: created.id,
      periodEnd: created.currentPeriodEnd,
      planName: created.plan.name,
    };
  }
  if (invoice.kind === "renewal" || invoice.subscriptionId) {
    // Extend the invoice's subscription; if it was cancelled since
    // issue (plan changed meanwhile), extend the current one.
    let subscription = invoice.subscriptionId
      ? await tx.subscription.findUnique({ where: { id: invoice.subscriptionId } })
      : null;
    if (!subscription || subscription.status === "CANCELLED") {
      subscription = await tx.subscription.findFirst({
        where: { organizationId: invoice.organizationId, status: { not: "CANCELLED" } },
        orderBy: { createdAt: "desc" },
      });
    }
    if (subscription) {
      const extended = await extendSubscriptionTx(tx, subscription, now);
      return {
        subscriptionId: extended.id,
        periodEnd: extended.currentPeriodEnd,
        planName: null,
      };
    }
  }
  return { subscriptionId: null, periodEnd: null, planName: null };
}

export interface PlanChangeQuote {
  subscriptionId: string;
  organizationId: string;
  currentPlan: { id: string; code: string; name: string };
  currentInterval: BillingInterval;
  currentPrice: number;
  newPlan: { id: string; code: string; name: string };
  newInterval: BillingInterval;
  newPrice: number;
  /** Unused fraction of the current period credited back (whole NPR). */
  prorationCredit: number;
  /** Amount due now for an upgrade (0 for a scheduled downgrade). */
  dueNow: number;
  direction: "upgrade" | "downgrade" | "same";
  remainingDays: number;
  periodDays: number;
}

/**
 * Proration: credit = current plan price × (remaining days / period
 * days), rounded to whole rupees; due = max(0, new price − credit).
 * Trialing subscriptions get no credit (nothing was paid). A cheaper
 * target is a downgrade: scheduled at period end, nothing due now.
 */
async function quotePlanChange(
  subscriptionId: string,
  planId: string,
  billingInterval: BillingInterval,
  now: Date = new Date(),
): Promise<PlanChangeQuote> {
  const subscription = await prisma.subscription.findUnique({
    where: { id: subscriptionId },
    include: { plan: { select: { id: true, code: true, name: true } } },
  });
  if (!subscription) throw AppError.notFound("Subscription not found");
  if (subscription.status === "CANCELLED") {
    throw AppError.badRequest("Subscription is cancelled");
  }
  const newPlan = await prisma.plan.findUnique({
    where: { id: planId },
    select: { id: true, code: true, name: true, status: true },
  });
  if (!newPlan) throw AppError.badRequest("Plan does not exist");
  if (newPlan.status !== "PUBLISHED") {
    throw AppError.badRequest(`Plan ${newPlan.code} is ${newPlan.status} — only PUBLISHED plans can be chosen`);
  }

  const [currentPrice, newPrice] = await Promise.all([
    planPrice(prisma, subscription.planId, subscription.billingInterval),
    planPrice(prisma, planId, billingInterval),
  ]);

  const periodStart = subscription.currentPeriodStart;
  const periodEnd = subscription.currentPeriodEnd;
  let periodDays = 0;
  let remainingDays = 0;
  let prorationCredit = 0;
  if (
    subscription.status !== "TRIALING" &&
    periodStart &&
    periodEnd &&
    periodEnd > periodStart
  ) {
    periodDays = (periodEnd.getTime() - periodStart.getTime()) / DAY_MS;
    remainingDays = Math.max(0, (periodEnd.getTime() - now.getTime()) / DAY_MS);
    const fraction = Math.min(1, remainingDays / periodDays);
    prorationCredit = Math.round(currentPrice * fraction);
  }

  const direction: PlanChangeQuote["direction"] =
    subscription.planId === planId && subscription.billingInterval === billingInterval
      ? "same"
      : newPrice >= currentPrice
        ? "upgrade"
        : "downgrade";

  return {
    subscriptionId,
    organizationId: subscription.organizationId,
    currentPlan: subscription.plan,
    currentInterval: subscription.billingInterval,
    currentPrice,
    newPlan: { id: newPlan.id, code: newPlan.code, name: newPlan.name },
    newInterval: billingInterval,
    newPrice,
    prorationCredit,
    dueNow: direction === "upgrade" ? Math.max(0, newPrice - prorationCredit) : 0,
    direction,
    remainingDays: Math.round(remainingDays * 10) / 10,
    periodDays: Math.round(periodDays * 10) / 10,
  };
}

export const billingService = {
  quotePlanChange,

  async listInvoices(filter?: { organizationId?: string; status?: string }) {
    const invoices = await prisma.invoice.findMany({
      where: {
        organizationId: filter?.organizationId,
        status: filter?.status as never,
      },
      orderBy: { createdAt: "desc" },
      take: 200,
      include: invoiceInclude,
    });
    return invoices.map(serializeInvoice);
  },

  async getInvoice(invoiceId: string): Promise<SerializedInvoice> {
    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: invoiceInclude,
    });
    if (!invoice) throw AppError.notFound("Invoice not found");
    return serializeInvoice(invoice);
  },

  /** Customer view: invoice must belong to the workspace's organization. */
  async getCustomerInvoice(
    organizationId: string,
    invoiceId: string,
  ): Promise<SerializedInvoice> {
    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, organizationId },
      include: invoiceInclude,
    });
    // 404, not 403 — other organizations' invoices must not be probeable.
    if (!invoice) throw AppError.notFound("Invoice not found");
    return serializeInvoice(invoice);
  },

  async createInvoice(admin: PlatformAdmin, rawInput: CreateInvoiceInput) {
    const input = createInvoiceSchema.parse(rawInput);
    const organization = await prisma.organization.findUnique({
      where: { id: input.organizationId },
      select: { id: true, name: true },
    });
    if (!organization) throw AppError.notFound("Organization not found");
    if (input.subscriptionId) {
      const subscription = await prisma.subscription.findFirst({
        where: { id: input.subscriptionId, organizationId: organization.id },
        select: { id: true },
      });
      if (!subscription) {
        throw AppError.badRequest("Subscription does not belong to this organization");
      }
    }
    const invoice = await prisma.$transaction((tx) =>
      createInvoiceTx(tx, {
        organizationId: organization.id,
        subscriptionId: input.subscriptionId ?? null,
        kind: "manual",
        lineItems: input.lineItems,
        taxRatePercent: input.taxRatePercent,
        dueInDays: input.dueInDays,
        notes: input.notes ?? null,
        issueImmediately: input.issueImmediately,
        createdByAdminId: admin.id,
      }),
    );
    await audit(admin, "invoice.created", "invoice", invoice.id, {
      organizationId: organization.id,
      number: invoice.number,
      total: invoice.total,
      status: invoice.status,
    });
    if (invoice.status === "OPEN") {
      await this.emailInvoiceIssued(invoice.id);
    }
    return this.getInvoice(invoice.id);
  },

  async emailInvoiceIssued(invoiceId: string): Promise<void> {
    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: { organization: { select: { name: true } } },
    });
    if (!invoice) return;
    const url = await customerInvoiceUrl(invoice.organizationId, invoice.id);
    await emailOwners(invoice.organizationId, (email) =>
      sendInvoiceEmail(email, {
        organizationName: invoice.organization.name,
        invoiceNumber: invoice.number,
        total: invoice.total,
        dueAt: invoice.dueAt,
        url,
      }),
    );
  },

  /** DRAFT → OPEN: stamps issued/due dates and emails the owners. */
  async issueInvoice(admin: PlatformAdmin, invoiceId: string, dueInDays = 7) {
    const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId } });
    if (!invoice) throw AppError.notFound("Invoice not found");
    if (invoice.status !== "DRAFT") {
      throw AppError.badRequest(`Only a DRAFT invoice can be issued (this one is ${invoice.status})`);
    }
    const now = new Date();
    await prisma.invoice.update({
      where: { id: invoiceId },
      data: {
        status: "OPEN",
        issuedAt: now,
        dueAt: new Date(now.getTime() + dueInDays * DAY_MS),
      },
    });
    await audit(admin, "invoice.issued", "invoice", invoiceId, {
      organizationId: invoice.organizationId,
      number: invoice.number,
      total: invoice.total,
    });
    await this.emailInvoiceIssued(invoiceId);
    return this.getInvoice(invoiceId);
  },

  /** OPEN/DRAFT → VOID. A PAID invoice can never be voided. */
  async voidInvoice(admin: PlatformAdmin, invoiceId: string) {
    const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId } });
    if (!invoice) throw AppError.notFound("Invoice not found");
    if (invoice.status === "PAID") {
      throw AppError.badRequest("A paid invoice cannot be voided — refund the payment instead");
    }
    if (invoice.status === "VOID") return this.getInvoice(invoiceId);
    await prisma.invoice.update({ where: { id: invoiceId }, data: { status: "VOID" } });
    await audit(admin, "invoice.voided", "invoice", invoiceId, {
      organizationId: invoice.organizationId,
      number: invoice.number,
      total: invoice.total,
    });
    return this.getInvoice(invoiceId);
  },

  /**
   * Renewal invoice for a subscription's current plan/interval.
   * Add-ons have no unit price yet, so they appear as Rs 0 lines the
   * admin can price by editing amounts on a manual invoice instead —
   * documented limitation, never silently charged.
   */
  async generateRenewalInvoice(
    actor: Actor,
    rawInput: GenerateRenewalInvoiceInput,
    now: Date = new Date(),
  ) {
    const input = generateRenewalInvoiceSchema.parse(rawInput);
    const subscription = await prisma.subscription.findUnique({
      where: { id: input.subscriptionId },
      include: {
        plan: { select: { id: true, name: true } },
        addons: true,
        organization: { select: { name: true } },
      },
    });
    if (!subscription) throw AppError.notFound("Subscription not found");
    const price = await planPrice(prisma, subscription.planId, subscription.billingInterval);
    const intervalLabel = subscription.billingInterval === "YEAR" ? "yearly" : "monthly";
    const invoice = await prisma.$transaction((tx) =>
      createInvoiceTx(tx, {
        organizationId: subscription.organizationId,
        subscriptionId: subscription.id,
        kind: "renewal",
        lineItems: [
          {
            description: `${subscription.plan.name} plan (${intervalLabel}) — renewal`,
            quantity: 1,
            unitAmount: price,
          },
          ...subscription.addons.map((addon) => ({
            description: `Add-on ${addon.key} × ${addon.quantity} (included/manual pricing)`,
            quantity: 1,
            unitAmount: 0,
          })),
        ],
        dueInDays: input.dueInDays,
        issueImmediately: input.issueImmediately,
        createdByAdminId: actor?.id ?? null,
        now,
      }),
    );
    await audit(actor, "invoice.created", "invoice", invoice.id, {
      organizationId: subscription.organizationId,
      number: invoice.number,
      total: invoice.total,
      kind: "renewal",
      subscriptionId: subscription.id,
    });
    if (invoice.status === "OPEN") {
      await this.emailInvoiceIssued(invoice.id);
    }
    return this.getInvoice(invoice.id);
  },

  /**
   * Quote + act on a plan change: upgrade → proration invoice
   * (applies on payment); downgrade → scheduled at period end.
   */
  async createPlanChange(admin: PlatformAdmin, rawInput: PlanChangeQuoteInput) {
    const input = planChangeQuoteSchema.parse(rawInput);
    const quote = await quotePlanChange(
      input.subscriptionId,
      input.planId,
      input.billingInterval,
    );
    if (quote.direction === "same") {
      throw AppError.badRequest(
        "Already on this plan and interval — generate a renewal invoice instead",
      );
    }

    if (quote.direction === "downgrade") {
      await prisma.subscription.update({
        where: { id: quote.subscriptionId },
        data: { pendingPlanId: quote.newPlan.id, pendingInterval: quote.newInterval },
      });
      await audit(admin, "subscription.plan_change_scheduled", "subscription", quote.subscriptionId, {
        organizationId: quote.organizationId,
        fromPlan: quote.currentPlan.code,
        toPlan: quote.newPlan.code,
        toInterval: quote.newInterval,
      });
      return { action: "scheduled" as const, quote, invoice: null };
    }

    const intervalLabel = quote.newInterval === "YEAR" ? "yearly" : "monthly";
    const invoice = await prisma.$transaction((tx) =>
      createInvoiceTx(tx, {
        organizationId: quote.organizationId,
        subscriptionId: quote.subscriptionId,
        kind: "upgrade",
        targetPlanId: quote.newPlan.id,
        targetInterval: quote.newInterval,
        lineItems: [
          {
            description: `${quote.newPlan.name} plan (${intervalLabel})`,
            quantity: 1,
            unitAmount: quote.newPrice,
          },
          ...(quote.prorationCredit > 0
            ? [
                {
                  description: `Proration credit — unused ${quote.currentPlan.name} period`,
                  quantity: 1,
                  unitAmount: -quote.prorationCredit,
                },
              ]
            : []),
        ],
        dueInDays: 7,
        issueImmediately: true,
        createdByAdminId: admin.id,
      }),
    );
    await audit(admin, "subscription.plan_change_invoiced", "subscription", quote.subscriptionId, {
      organizationId: quote.organizationId,
      fromPlan: quote.currentPlan.code,
      toPlan: quote.newPlan.code,
      toInterval: quote.newInterval,
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      dueNow: quote.dueNow,
      prorationCredit: quote.prorationCredit,
    });
    await this.emailInvoiceIssued(invoice.id);
    return { action: "invoice" as const, quote, invoice: await this.getInvoice(invoice.id) };
  },

  async cancelScheduledPlanChange(admin: PlatformAdmin, subscriptionId: string) {
    const subscription = await prisma.subscription.findUnique({
      where: { id: subscriptionId },
      select: { id: true, organizationId: true, pendingPlanId: true },
    });
    if (!subscription) throw AppError.notFound("Subscription not found");
    await prisma.subscription.update({
      where: { id: subscriptionId },
      data: { pendingPlanId: null, pendingInterval: null },
    });
    await audit(admin, "subscription.plan_change_cancelled", "subscription", subscriptionId, {
      organizationId: subscription.organizationId,
      pendingPlanId: subscription.pendingPlanId,
    });
    return { subscriptionId, pendingPlanId: null };
  },

  /**
   * Record a payment received offline. Fully paying an invoice
   * applies it (renewal extension / plan switch); partial payments
   * only reduce the balance. This is the exact path a future
   * gateway webhook will call after verifying its signature.
   */
  async recordPayment(admin: PlatformAdmin, rawInput: RecordPaymentInput) {
    const input = recordPaymentSchema.parse(rawInput);
    const now = input.paidAt ? new Date(input.paidAt) : new Date();

    const result = await prisma.$transaction(async (tx) => {
      const invoice = input.invoiceId
        ? await tx.invoice.findUnique({
            where: { id: input.invoiceId },
            include: { payments: { where: { status: "SUCCEEDED" } } },
          })
        : null;
      if (input.invoiceId && !invoice) throw AppError.notFound("Invoice not found");

      const organizationId = invoice?.organizationId ?? input.organizationId;
      if (!organizationId) {
        throw AppError.badRequest("organizationId is required without an invoice");
      }
      if (input.organizationId && invoice && input.organizationId !== invoice.organizationId) {
        throw AppError.badRequest("Invoice belongs to a different organization");
      }
      const organization = await tx.organization.findUnique({
        where: { id: organizationId },
        select: { id: true, name: true },
      });
      if (!organization) throw AppError.notFound("Organization not found");

      let balanceDue: number | null = null;
      if (invoice) {
        if (invoice.status === "DRAFT") {
          throw AppError.badRequest("Issue the invoice before recording a payment");
        }
        if (invoice.status === "VOID") {
          throw AppError.badRequest("This invoice is void");
        }
        if (invoice.status === "PAID") {
          throw AppError.badRequest("This invoice is already paid");
        }
        const paidSoFar = invoice.payments.reduce((sum, p) => sum + p.amount, 0);
        balanceDue = invoice.total - paidSoFar;
        if (input.amount > balanceDue) {
          throw AppError.badRequest(
            `Payment exceeds the balance due (Rs ${balanceDue.toLocaleString("en-IN")})`,
          );
        }
        if (input.amount === 0 && invoice.total !== 0) {
          throw AppError.badRequest("Payment amount must be greater than zero");
        }
      } else if (input.amount === 0) {
        throw AppError.badRequest("Payment amount must be greater than zero");
      }

      const payment = await tx.payment.create({
        data: {
          organizationId,
          invoiceId: invoice?.id ?? null,
          subscriptionId: input.subscriptionId ?? invoice?.subscriptionId ?? null,
          amount: input.amount,
          method: input.method,
          status: "SUCCEEDED",
          providerRef: input.providerRef ?? null,
          recordedByAdminId: admin.id,
          paidAt: now,
          notes: input.notes ?? null,
        },
      });

      let invoicePaid = false;
      let applied: Awaited<ReturnType<typeof applyPaidInvoiceTx>> = {
        subscriptionId: null,
        periodEnd: null,
        planName: null,
      };

      if (invoice && balanceDue !== null && input.amount >= balanceDue) {
        invoicePaid = true;
        await tx.invoice.update({
          where: { id: invoice.id },
          data: { status: "PAID", paidAt: now },
        });
        applied = await applyPaidInvoiceTx(tx, invoice, now);
        if (applied.subscriptionId && applied.subscriptionId !== payment.subscriptionId) {
          await tx.payment.update({
            where: { id: payment.id },
            data: { subscriptionId: applied.subscriptionId },
          });
        }
      } else if (!invoice && input.extendSubscription && input.subscriptionId) {
        const subscription = await tx.subscription.findFirst({
          where: { id: input.subscriptionId, organizationId },
        });
        if (!subscription) {
          throw AppError.badRequest("Subscription does not belong to this organization");
        }
        const extended = await extendSubscriptionTx(tx, subscription, now);
        applied = {
          subscriptionId: extended.id,
          periodEnd: extended.currentPeriodEnd,
          planName: null,
        };
      }

      return { payment, invoice, organization, invoicePaid, applied };
    });

    await audit(admin, "payment.recorded", "payment", result.payment.id, {
      organizationId: result.organization.id,
      amount: result.payment.amount,
      method: result.payment.method,
      invoiceId: result.invoice?.id ?? null,
      invoiceNumber: result.invoice?.number ?? null,
      invoicePaid: result.invoicePaid,
      subscriptionId: result.applied.subscriptionId,
    });
    if (result.invoicePaid && result.invoice) {
      await audit(admin, "invoice.paid", "invoice", result.invoice.id, {
        organizationId: result.organization.id,
        number: result.invoice.number,
        total: result.invoice.total,
        subscriptionId: result.applied.subscriptionId,
        planName: result.applied.planName,
      });
    }

    if (result.invoicePaid || result.applied.subscriptionId) {
      await emailOwners(result.organization.id, (email) =>
        sendPaymentReceivedEmail(email, {
          organizationName: result.organization.name,
          amount: result.payment.amount,
          invoiceNumber: result.invoice?.number ?? null,
          periodEnd: result.applied.periodEnd,
        }),
      );
    }

    return {
      payment: result.payment,
      invoice: result.invoice ? await this.getInvoice(result.invoice.id) : null,
      invoicePaid: result.invoicePaid,
      subscriptionId: result.applied.subscriptionId,
      periodEnd: result.applied.periodEnd,
    };
  },

  /**
   * Mark a payment refunded. If it was covering a PAID invoice, the
   * invoice reopens. Subscription extension/plan switch is NOT
   * rolled back automatically — the admin adjusts the subscription
   * manually (documented limit; money already moved offline).
   */
  async refundPayment(admin: PlatformAdmin, paymentId: string) {
    const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment) throw AppError.notFound("Payment not found");
    if (payment.status !== "SUCCEEDED") {
      throw AppError.badRequest(`Only a SUCCEEDED payment can be refunded (this one is ${payment.status})`);
    }
    const reopenedInvoiceId = await prisma.$transaction(async (tx) => {
      await tx.payment.update({ where: { id: paymentId }, data: { status: "REFUNDED" } });
      if (!payment.invoiceId) return null;
      const invoice = await tx.invoice.findUnique({
        where: { id: payment.invoiceId },
        include: { payments: { where: { status: "SUCCEEDED" } } },
      });
      if (!invoice || invoice.status !== "PAID") return null;
      const paidSoFar = invoice.payments.reduce((sum, p) => sum + p.amount, 0);
      if (paidSoFar >= invoice.total) return null;
      await tx.invoice.update({
        where: { id: invoice.id },
        data: { status: "OPEN", paidAt: null },
      });
      return invoice.id;
    });
    await audit(admin, "payment.refunded", "payment", paymentId, {
      organizationId: payment.organizationId,
      amount: payment.amount,
      invoiceId: payment.invoiceId,
      reopenedInvoiceId,
    });
    return { paymentId, status: "REFUNDED" as const, reopenedInvoiceId };
  },

  async listPayments(filter?: { organizationId?: string }) {
    return prisma.payment.findMany({
      where: { organizationId: filter?.organizationId },
      orderBy: { createdAt: "desc" },
      take: 200,
      include: {
        organization: { select: { id: true, name: true } },
        invoice: { select: { id: true, number: true } },
      },
    });
  },

  // ─── Upgrade requests ─────────────────────────────────────────────

  async listBillingRequests(filter?: { status?: string }) {
    return prisma.billingRequest.findMany({
      where: { status: filter?.status as never },
      orderBy: { createdAt: "desc" },
      take: 200,
      include: {
        organization: { select: { id: true, name: true, slug: true } },
        requestedPlan: { select: { id: true, code: true, name: true, version: true } },
        requestedBy: { select: { id: true, name: true, email: true } },
      },
    });
  },

  /** Customer OWNER/ADMIN (route checks permission) requests a plan. */
  async createUpgradeRequest(
    user: { id: string; email: string },
    organizationId: string,
    rawInput: CreateUpgradeRequestInput,
  ) {
    const input = createUpgradeRequestSchema.parse(rawInput);
    const [organization, plan, pending] = await Promise.all([
      prisma.organization.findUnique({
        where: { id: organizationId },
        select: { id: true, name: true },
      }),
      prisma.plan.findUnique({
        where: { id: input.planId },
        select: { id: true, code: true, name: true, status: true, isPublic: true },
      }),
      prisma.billingRequest.findFirst({
        where: { organizationId, status: "PENDING" },
        select: { id: true },
      }),
    ]);
    if (!organization) throw AppError.notFound("Organization not found");
    if (!plan || plan.status !== "PUBLISHED" || !plan.isPublic) {
      throw AppError.badRequest("That plan is not available");
    }
    if (pending) {
      throw new AppError(
        "Your organization already has a pending upgrade request — Nepal Tech will review it shortly",
        "BILLING_REQUEST_PENDING",
        409,
      );
    }
    const request = await prisma.billingRequest.create({
      data: {
        organizationId,
        requestedPlanId: plan.id,
        billingInterval: input.billingInterval,
        note: input.note ?? null,
        requestedByUserId: user.id,
      },
      include: {
        requestedPlan: { select: { id: true, code: true, name: true } },
      },
    });
    await prisma.platformAuditLog.create({
      data: {
        actorId: user.id,
        actorEmail: user.email,
        action: "billing_request.created",
        targetType: "billing_request",
        targetId: request.id,
        metadata: {
          organizationId,
          organizationName: organization.name,
          requestedPlan: plan.code,
          billingInterval: input.billingInterval,
        },
      },
    });
    const admins = await prisma.user.findMany({
      where: { isPlatformAdmin: true },
      select: { email: true },
    });
    const url = `${getEnv().APP_URL.replace(/\/$/, "")}/admin/billing`;
    for (const adminUser of admins) {
      try {
        await sendBillingRequestEmail(adminUser.email, {
          organizationName: organization.name,
          requestedPlanName: plan.name,
          billingInterval: input.billingInterval,
          requestedByEmail: user.email,
          url,
        });
      } catch (error) {
        console.error("[billing] request email failed:", error instanceof Error ? error.message : error);
      }
    }
    return request;
  },

  /**
   * Approve: generate the invoice that activates the requested plan
   * (proration upgrade invoice mid-period, renewal invoice if same
   * plan, first invoice if no subscription, scheduled downgrade if
   * cheaper). Payment — recorded manually — drives activation.
   */
  async approveBillingRequest(
    admin: PlatformAdmin,
    requestId: string,
    reviewNote?: string | null,
  ) {
    const request = await prisma.billingRequest.findUnique({
      where: { id: requestId },
      include: {
        organization: { select: { id: true, name: true } },
        requestedPlan: { select: { id: true, code: true, name: true } },
      },
    });
    if (!request) throw AppError.notFound("Billing request not found");
    if (request.status !== "PENDING") {
      throw AppError.badRequest(`Request is already ${request.status}`);
    }

    const current = await getCurrentSubscription(request.organizationId);
    let invoice: SerializedInvoice | null = null;
    let scheduled = false;

    if (!current) {
      const price = await planPrice(prisma, request.requestedPlanId, request.billingInterval);
      const created = await prisma.$transaction((tx) =>
        createInvoiceTx(tx, {
          organizationId: request.organizationId,
          kind: "upgrade",
          targetPlanId: request.requestedPlanId,
          targetInterval: request.billingInterval,
          lineItems: [
            {
              description: `${request.requestedPlan.name} plan (${request.billingInterval === "YEAR" ? "yearly" : "monthly"})`,
              quantity: 1,
              unitAmount: price,
            },
          ],
          dueInDays: 7,
          issueImmediately: true,
          createdByAdminId: admin.id,
        }),
      );
      invoice = await this.getInvoice(created.id);
      await this.emailInvoiceIssued(created.id);
    } else if (
      current.planId === request.requestedPlanId &&
      current.billingInterval === request.billingInterval
    ) {
      invoice = await this.generateRenewalInvoice(admin, {
        subscriptionId: current.id,
        dueInDays: 7,
        issueImmediately: true,
      });
    } else {
      const result = await this.createPlanChange(admin, {
        subscriptionId: current.id,
        planId: request.requestedPlanId,
        billingInterval: request.billingInterval,
      });
      invoice = result.invoice;
      scheduled = result.action === "scheduled";
    }

    const updated = await prisma.billingRequest.update({
      where: { id: requestId },
      data: { status: "APPROVED", reviewedByAdminId: admin.id, reviewNote: reviewNote ?? null },
    });
    await audit(admin, "billing_request.approved", "billing_request", requestId, {
      organizationId: request.organizationId,
      requestedPlan: request.requestedPlan.code,
      invoiceId: invoice?.id ?? null,
      invoiceNumber: invoice?.number ?? null,
      scheduled,
    });
    const url = invoice
      ? await customerInvoiceUrl(request.organizationId, invoice.id)
      : null;
    await emailOwners(request.organizationId, (email) =>
      sendBillingRequestDecisionEmail(email, {
        organizationName: request.organization.name,
        requestedPlanName: request.requestedPlan.name,
        approved: true,
        invoiceNumber: invoice?.number ?? null,
        reviewNote: reviewNote ?? null,
        url,
      }),
    );
    return { request: updated, invoice, scheduled };
  },

  async rejectBillingRequest(
    admin: PlatformAdmin,
    requestId: string,
    reviewNote?: string | null,
  ) {
    const request = await prisma.billingRequest.findUnique({
      where: { id: requestId },
      include: {
        organization: { select: { name: true } },
        requestedPlan: { select: { code: true, name: true } },
      },
    });
    if (!request) throw AppError.notFound("Billing request not found");
    if (request.status !== "PENDING") {
      throw AppError.badRequest(`Request is already ${request.status}`);
    }
    const updated = await prisma.billingRequest.update({
      where: { id: requestId },
      data: { status: "REJECTED", reviewedByAdminId: admin.id, reviewNote: reviewNote ?? null },
    });
    await audit(admin, "billing_request.rejected", "billing_request", requestId, {
      organizationId: request.organizationId,
      requestedPlan: request.requestedPlan.code,
      reviewNote: reviewNote ?? null,
    });
    await emailOwners(request.organizationId, (email) =>
      sendBillingRequestDecisionEmail(email, {
        organizationName: request.organization.name,
        requestedPlanName: request.requestedPlan.name,
        approved: false,
        invoiceNumber: null,
        reviewNote: reviewNote ?? null,
        url: null,
      }),
    );
    return { request: updated };
  },

  /** Customer billing bundle for Settings → Plan & Usage. */
  async customerBilling(organizationId: string) {
    const [invoices, pendingRequest, plans, current] = await Promise.all([
      prisma.invoice.findMany({
        where: { organizationId, status: { not: "DRAFT" } },
        orderBy: { createdAt: "desc" },
        take: 50,
        include: invoiceInclude,
      }),
      prisma.billingRequest.findFirst({
        where: { organizationId, status: "PENDING" },
        orderBy: { createdAt: "desc" },
        include: {
          requestedPlan: { select: { id: true, code: true, name: true } },
        },
      }),
      prisma.plan.findMany({
        where: { status: "PUBLISHED", isPublic: true },
        orderBy: [{ sortOrder: "asc" }, { version: "desc" }],
        include: { prices: true },
      }),
      getCurrentSubscription(organizationId),
    ]);
    // Latest published version per plan code.
    const seen = new Set<string>();
    const planOptions = plans
      .filter((plan) => {
        if (seen.has(plan.code)) return false;
        seen.add(plan.code);
        return true;
      })
      .map((plan) => ({
        id: plan.id,
        code: plan.code,
        name: plan.name,
        prices: plan.prices.map((p) => ({ interval: p.interval, amount: p.amount })),
      }));
    return {
      invoices: invoices.map(serializeInvoice),
      pendingRequest: pendingRequest
        ? {
            id: pendingRequest.id,
            planName: pendingRequest.requestedPlan.name,
            billingInterval: pendingRequest.billingInterval,
            createdAt: pendingRequest.createdAt,
          }
        : null,
      plans: planOptions,
      currentPlanId: current?.planId ?? null,
      currentInterval: current?.billingInterval ?? null,
      pendingPlanId: current?.pendingPlanId ?? null,
    };
  },
};

/**
 * Billing part of the lifecycle sweep (called by
 * subscription-lifecycle.service): apply scheduled downgrades whose
 * period has ended, and dunning reminders for overdue OPEN invoices.
 * A scheduled downgrade takes effect at period end regardless of
 * payment — the elapsed period was already paid for; the new period
 * is billable via the auto-generated OPEN renewal invoice, and the
 * normal past-due lifecycle governs if it stays unpaid.
 */
export async function runBillingSweep(
  now: Date = new Date(),
): Promise<{ planChanges: { organizationId: string; organizationName: string; toPlan: string }[]; reminders: number }> {
  const planChanges: { organizationId: string; organizationName: string; toPlan: string }[] = [];

  const due = await prisma.subscription.findMany({
    where: {
      status: "ACTIVE",
      pendingPlanId: { not: null },
      currentPeriodEnd: { lt: now },
      // Soft-deleted organizations: no plan changes, no new invoices.
      organization: { deletedAt: null },
    },
    include: { organization: { select: { name: true } } },
    orderBy: { createdAt: "asc" },
  });

  for (const sub of due) {
    const newest = await prisma.subscription.findFirst({
      where: { organizationId: sub.organizationId, status: { not: "CANCELLED" } },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    if (newest?.id !== sub.id || !sub.pendingPlanId || !sub.currentPeriodEnd) continue;
    const interval = sub.pendingInterval ?? sub.billingInterval;
    const periodStart = sub.currentPeriodEnd;

    const { created } = await prisma.$transaction((tx) =>
      switchSubscriptionPlanTx(tx, {
        organizationId: sub.organizationId,
        planId: sub.pendingPlanId as string,
        billingInterval: interval,
        periodStart,
        now,
      }),
    );
    const invoice = await billingService.generateRenewalInvoice(
      null,
      { subscriptionId: created.id, dueInDays: 7, issueImmediately: true },
      now,
    );
    await audit(null, "subscription.plan_change_applied", "subscription", created.id, {
      organizationId: sub.organizationId,
      fromSubscriptionId: sub.id,
      toPlan: created.plan.code,
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
    });
    const url = await customerInvoiceUrl(sub.organizationId, invoice.id);
    await emailOwners(sub.organizationId, (email) =>
      sendPlanChangedEmail(email, {
        organizationName: sub.organization.name,
        planName: created.plan.name,
        invoiceNumber: invoice.number,
        url,
      }),
    );
    planChanges.push({
      organizationId: sub.organizationId,
      organizationName: sub.organization.name,
      toPlan: created.plan.code,
    });
  }

  // Dunning: OPEN + overdue, at most one reminder per 3 days.
  const overdue = await prisma.invoice.findMany({
    where: {
      status: "OPEN",
      dueAt: { lt: now },
      // Soft-deleted organizations get no dunning reminders.
      organization: { deletedAt: null },
      OR: [
        { lastReminderAt: null },
        { lastReminderAt: { lt: new Date(now.getTime() - 3 * DAY_MS) } },
      ],
    },
    include: { organization: { select: { name: true } } },
    orderBy: { dueAt: "asc" },
    take: 200,
  });
  let reminders = 0;
  for (const invoice of overdue) {
    await prisma.invoice.update({
      where: { id: invoice.id },
      data: { lastReminderAt: now },
    });
    await audit(null, "invoice.reminder_sent", "invoice", invoice.id, {
      organizationId: invoice.organizationId,
      number: invoice.number,
      total: invoice.total,
      dueAt: invoice.dueAt?.toISOString() ?? null,
    });
    const url = await customerInvoiceUrl(invoice.organizationId, invoice.id);
    await emailOwners(invoice.organizationId, (email) =>
      sendInvoiceReminderEmail(email, {
        organizationName: invoice.organization.name,
        invoiceNumber: invoice.number,
        total: invoice.total,
        dueAt: invoice.dueAt,
        url,
      }),
    );
    reminders += 1;
  }

  return { planChanges, reminders };
}
