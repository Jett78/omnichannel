import {
  sendSubscriptionLifecycleEmail,
  type SubscriptionLifecycleNotice,
} from "@/lib/mail";
import { prisma } from "@/lib/prisma";
import { runBillingSweep } from "@/services/billing.service";

/**
 * Subscription lifecycle sweep (Phase D).
 *
 * Transitions (evaluated in sequence per subscription, so a
 * subscription neglected across several windows lands in the correct
 * state in one run):
 *   TRIALING  trialEndsAt < now        → PAST_DUE  (grace = trialEndsAt + 7d)
 *   ACTIVE    currentPeriodEnd < now   → PAST_DUE  (grace = periodEnd + 7d)
 *   PAST_DUE  graceEndsAt < now        → READ_ONLY
 *   READ_ONLY statusChangedAt + 14d    → SUSPENDED
 *
 * Status restrictions only bite in HARD enforcement mode (see
 * lib/entitlement-enforcement.ts); the sweep itself is mode-blind —
 * status is a billing fact, enforcement decides its consequences.
 *
 * Every transition is audit-logged (actorEmail system:lifecycle) and
 * emails the organization's workspace OWNERs once, at transition
 * time only. Mail failures never fail the sweep.
 *
 * Runs daily from the worker (subscription-lifecycle queue) and on
 * demand via POST /api/admin/subscriptions/lifecycle/run.
 */

export const GRACE_DAYS = 7;
export const READ_ONLY_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface LifecycleTransition {
  subscriptionId: string;
  organizationId: string;
  organizationName: string;
  from: string;
  to: string;
}

interface SubscriptionRow {
  id: string;
  organizationId: string;
  status: string;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  graceEndsAt: Date | null;
  statusChangedAt: Date;
  organization: { name: string };
}

async function notifyOwners(
  organizationId: string,
  organizationName: string,
  notice: SubscriptionLifecycleNotice,
  graceEndsAt: Date | null,
): Promise<void> {
  try {
    const owners = await prisma.workspaceMember.findMany({
      where: { workspace: { organizationId }, role: "OWNER" },
      select: { user: { select: { email: true } } },
      distinct: ["userId"],
    });
    for (const owner of owners) {
      try {
        await sendSubscriptionLifecycleEmail(
          owner.user.email,
          notice,
          organizationName,
          graceEndsAt,
        );
      } catch (error) {
        console.error(
          `[lifecycle] notice email to ${owner.user.email} failed:`,
          error instanceof Error ? error.message : error,
        );
      }
    }
  } catch (error) {
    console.error(
      "[lifecycle] owner lookup for notice failed:",
      error instanceof Error ? error.message : error,
    );
  }
}

async function transition(
  sub: SubscriptionRow,
  to: string,
  now: Date,
  graceEndsAt: Date | null,
  notice: SubscriptionLifecycleNotice,
  transitions: LifecycleTransition[],
  // Effective start of the new status. READ_ONLY backdates to the
  // grace end so a sweep that was offline for weeks still suspends
  // on schedule (grace end + 14d), chaining in a single run.
  statusChangedAt: Date = now,
): Promise<void> {
  await prisma.subscription.update({
    where: { id: sub.id },
    data: { status: to as never, statusChangedAt, graceEndsAt },
  });
  await prisma.platformAuditLog.create({
    data: {
      actorId: null,
      actorEmail: "system:lifecycle",
      action: "subscription.lifecycle_transition",
      targetType: "subscription",
      targetId: sub.id,
      metadata: {
        organizationId: sub.organizationId,
        from: sub.status,
        to,
        graceEndsAt: graceEndsAt?.toISOString() ?? null,
      },
    },
  });
  transitions.push({
    subscriptionId: sub.id,
    organizationId: sub.organizationId,
    organizationName: sub.organization.name,
    from: sub.status,
    to,
  });
  await notifyOwners(sub.organizationId, sub.organization.name, notice, graceEndsAt);
  sub.status = to;
  sub.statusChangedAt = statusChangedAt;
  sub.graceEndsAt = graceEndsAt;
}

export async function runLifecycleSweep(
  now: Date = new Date(),
): Promise<{
  transitions: LifecycleTransition[];
  planChanges: { organizationId: string; organizationName: string; toPlan: string }[];
  reminders: number;
}> {
  // Phase E billing first: a scheduled downgrade whose period ended
  // switches plan (with a renewal invoice) instead of going
  // PAST_DUE on the old plan; overdue invoices get dunning reminders.
  const billing = await runBillingSweep(now);
  const candidates = await prisma.subscription.findMany({
    where: {
      status: { in: ["TRIALING", "ACTIVE", "PAST_DUE", "READ_ONLY"] },
      // Soft-deleted organizations: no transitions, no owner emails.
      organization: { deletedAt: null },
    },
    select: {
      id: true,
      organizationId: true,
      status: true,
      trialEndsAt: true,
      currentPeriodEnd: true,
      graceEndsAt: true,
      statusChangedAt: true,
      organization: { select: { name: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  const transitions: LifecycleTransition[] = [];

  for (const sub of candidates) {
    // Only the current (newest non-CANCELLED) subscription per org is
    // swept; historical rows keep their final status. Candidates are
    // all non-CANCELLED, so skip any that is not the newest for its
    // organization.
    const newest = await prisma.subscription.findFirst({
      where: { organizationId: sub.organizationId, status: { not: "CANCELLED" } },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    if (newest?.id !== sub.id) continue;

    if (sub.status === "TRIALING" && sub.trialEndsAt && sub.trialEndsAt < now) {
      const graceEndsAt = new Date(sub.trialEndsAt.getTime() + GRACE_DAYS * DAY_MS);
      await transition(sub, "PAST_DUE", now, graceEndsAt, "trial_ended", transitions);
    } else if (
      sub.status === "ACTIVE" &&
      sub.currentPeriodEnd &&
      sub.currentPeriodEnd < now
    ) {
      const graceEndsAt = new Date(sub.currentPeriodEnd.getTime() + GRACE_DAYS * DAY_MS);
      await transition(sub, "PAST_DUE", now, graceEndsAt, "past_due", transitions);
    }

    if (sub.status === "PAST_DUE") {
      // Admin-set PAST_DUE without a grace stamp: grace runs from
      // when the status last changed.
      const graceEndsAt =
        sub.graceEndsAt ?? new Date(sub.statusChangedAt.getTime() + GRACE_DAYS * DAY_MS);
      if (graceEndsAt < now) {
        await transition(
          sub,
          "READ_ONLY",
          now,
          graceEndsAt,
          "read_only",
          transitions,
          graceEndsAt,
        );
      }
    }

    if (
      sub.status === "READ_ONLY" &&
      sub.statusChangedAt.getTime() + READ_ONLY_DAYS * DAY_MS < now.getTime()
    ) {
      await transition(sub, "SUSPENDED", now, sub.graceEndsAt, "suspended", transitions);
    }
  }

  return { transitions, planChanges: billing.planChanges, reminders: billing.reminders };
}
