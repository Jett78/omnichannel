import {
  ENTITLEMENT_REGISTRY,
  countActiveConversations,
  getEffectiveEntitlements,
  getOrganizationUsage,
  kathmanduMonthStart,
  type EffectiveEntitlements,
  type EntitlementDbClient,
  type EntitlementKey,
} from "@/lib/entitlements";
import { assertChannelNotConnectedElsewhere } from "@/lib/channel-identity";
import { AppError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";
import {
  workspaceUnavailableReason,
  type WorkspaceUnavailableReason,
} from "@/lib/workspace-availability";
import type { Prisma } from "@/generated/prisma/client";

/**
 * Plan enforcement (Phase D).
 *
 * Semantics — one place decides, every gate calls here:
 *  - SHADOW: checks compute and log a structured shadow violation,
 *    NEVER block. This is the default for every subscription.
 *  - SOFT: quota/feature violations block with 403
 *    (PLAN_LIMIT_EXCEEDED / FEATURE_NOT_IN_PLAN). Lifecycle status
 *    restrictions are NOT applied.
 *  - HARD: SOFT + lifecycle restrictions — READ_ONLY and SUSPENDED
 *    subscriptions cannot send messages, connect channels, invite
 *    members, use AI, or activate automation. Inbound capture always
 *    continues; customer messages are never silently dropped.
 *  - No subscription assigned → SHADOW with registry defaults. An
 *    unassigned organization is never blocked by surprise.
 *  - Unlimited (null) limits never block.
 *
 * Usage definitions live in getOrganizationUsage (lib/entitlements)
 * and are shared with the admin usage report, so the number a
 * customer is blocked at is the number the report showed.
 *
 * Race safety: structural creates (invite, team, knowledge entry/
 * document, webhook, workspace, automation rule) run the check and
 * the insert in one transaction after taking a row lock on the
 * Organization (lockOrganization), serializing per-organization
 * creates. Channel connects are check-then-create without the lock
 * (OAuth callbacks span external calls); a narrow race can let one
 * extra channel through, which the next connect then sees as
 * over-limit. AI quota is check-then-log (documented v1).
 */

export type EnforcementMode = "SHADOW" | "SOFT" | "HARD";

export interface WorkspaceEntitlements {
  workspaceId: string;
  organizationId: string;
  mode: EnforcementMode;
  effective: EffectiveEntitlements;
  /** Soft-deleted organization: restricted in EVERY mode (see below). */
  organizationDeleted: boolean;
  /** Suspended workspace: restricted in EVERY mode (see below). */
  workspaceSuspended: boolean;
  /** Either cut-off applies (organization deletion wins). */
  unavailableReason: WorkspaceUnavailableReason | null;
}

function modeOf(effective: EffectiveEntitlements): EnforcementMode {
  const mode = effective.subscription?.enforcementMode;
  return mode === "SOFT" || mode === "HARD" ? mode : "SHADOW";
}

export async function resolveWorkspaceEntitlements(
  workspaceId: string,
  client: EntitlementDbClient = prisma,
): Promise<WorkspaceEntitlements> {
  const workspace = await client.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      organizationId: true,
      suspendedAt: true,
      organization: { select: { deletedAt: true } },
    },
  });
  if (!workspace) throw AppError.notFound("Workspace not found");
  const effective = await getEffectiveEntitlements(
    workspace.organizationId,
    workspaceId,
    client,
  );
  return {
    workspaceId,
    organizationId: workspace.organizationId,
    mode: modeOf(effective),
    effective,
    organizationDeleted: workspace.organization.deletedAt !== null,
    workspaceSuspended: workspace.suspendedAt !== null,
    unavailableReason: workspaceUnavailableReason(workspace),
  };
}

export async function resolveOrganizationEntitlements(
  organizationId: string,
  client: EntitlementDbClient = prisma,
): Promise<{
  organizationId: string;
  mode: EnforcementMode;
  effective: EffectiveEntitlements;
  organizationDeleted: boolean;
}> {
  const [effective, organization] = await Promise.all([
    getEffectiveEntitlements(organizationId, undefined, client),
    client.organization.findUnique({
      where: { id: organizationId },
      select: { deletedAt: true },
    }),
  ]);
  return {
    organizationId,
    mode: modeOf(effective),
    effective,
    organizationDeleted: organization?.deletedAt != null,
  };
}

/**
 * Unavailable-workspace gate (soft-deleted organization or suspended
 * workspace). Unlike lifecycle restrictions this bites in every
 * enforcement mode (SHADOW included): both are explicit superadmin
 * actions, not billing states. Sends, connects, invites, AI,
 * automation activation and quota-consuming creates all stop; data
 * is kept for restore/resume.
 */
function assertWorkspaceAvailable(resolved: {
  unavailableReason?: WorkspaceUnavailableReason | null;
  organizationDeleted: boolean;
}): void {
  const reason =
    resolved.unavailableReason ??
    (resolved.organizationDeleted ? "organization_deleted" : null);
  if (reason === "organization_deleted") {
    throw new AppError(
      "This organization has been deleted, so this action is unavailable. Contact Nepal Tech if this is a mistake.",
      "ORGANIZATION_DELETED",
      403,
    );
  }
  if (reason === "workspace_suspended") {
    throw new AppError(
      "This workspace is suspended, so this action is unavailable. Contact Nepal Tech if this is a mistake.",
      "WORKSPACE_SUSPENDED",
      403,
    );
  }
}

/**
 * Serialize structural creates per organization: row-lock the
 * Organization inside the caller's transaction so count + insert
 * cannot interleave with a concurrent create for the same org.
 */
export async function lockOrganization(
  tx: Prisma.TransactionClient,
  organizationId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${organizationId} FOR UPDATE`;
}

function planName(effective: EffectiveEntitlements): string {
  return effective.plan ? `${effective.plan.name} plan` : "current plan";
}

function formatQuantity(key: EntitlementKey, value: number): string {
  if (key === "knowledge.storage.bytes") {
    const mb = value / (1024 * 1024);
    if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
    if (mb >= 0.1) return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
    // Sub-0.1 MB limits (e.g. a plan saved as 10 bytes before the MB
    // input fix) must not read as "0.0 MB" — name the real value.
    if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${value} bytes`;
  }
  return value.toLocaleString("en-US");
}

function logShadowViolation(entry: {
  organizationId: string;
  workspaceId?: string;
  key: string;
  usage?: number;
  limit?: number | boolean | null;
  status?: string;
  action?: string;
}): void {
  console.log(
    JSON.stringify({ event: "entitlement.shadow_violation", ...entry }),
  );
}

export interface QuotaEvaluation {
  allowed: boolean;
  usage: number;
  limit: number | null;
  mode: EnforcementMode;
}

async function evaluateQuota(
  resolved: { organizationId: string; mode: EnforcementMode; effective: EffectiveEntitlements },
  workspaceId: string | undefined,
  key: EntitlementKey,
  increment: number,
  client: EntitlementDbClient,
): Promise<QuotaEvaluation> {
  const limit = resolved.effective.values[key];
  if (typeof limit !== "number") {
    // Unlimited (null) or a mis-typed feature value: never blocks.
    return { allowed: true, usage: 0, limit: null, mode: resolved.mode };
  }
  const usage = await getOrganizationUsage(resolved.organizationId, client);
  const current = usage.byKey[key] ?? 0;
  // Increment 0 (e.g. re-inviting an email that already holds a seat)
  // consumes nothing and is allowed even when already over the limit.
  const allowed = increment <= 0 || current + increment <= limit;
  if (!allowed && resolved.mode === "SHADOW") {
    logShadowViolation({
      organizationId: resolved.organizationId,
      workspaceId,
      key,
      usage: current,
      limit,
    });
  }
  return { allowed, usage: current, limit, mode: resolved.mode };
}

function quotaError(
  resolved: { effective: EffectiveEntitlements },
  key: EntitlementKey,
  evaluation: QuotaEvaluation,
): AppError {
  const limit = evaluation.limit ?? 0;
  const rawLabel = ENTITLEMENT_REGISTRY[key].label.toLowerCase();
  const SINGULAR: Partial<Record<EntitlementKey, string>> = {
    "members.max": "team member (seat)",
    "channels.max": "connected channel",
    "workspaces.max": "workspace",
    "teams.max": "team",
    "knowledge.entries.max": "knowledge entry",
    "knowledge.documents.max": "knowledge document",
    "automation.rules.max": "enabled automation rule",
    "webhooks.max": "outgoing webhook",
  };
  const label = limit === 1 ? (SINGULAR[key] ?? rawLabel) : rawLabel;
  return new AppError(
    `Your ${planName(resolved.effective)} includes ${formatQuantity(key, limit)} ${label} ` +
      `and ${formatQuantity(key, evaluation.usage)} ${key === "knowledge.storage.bytes" || evaluation.usage === 1 ? "is" : "are"} in use. ` +
      `Contact Nepal Tech to upgrade.`,
    "PLAN_LIMIT_EXCEEDED",
    403,
  );
}

/**
 * Assert the organization has room for `increment` more of a quantity
 * entitlement. Blocks in SOFT/HARD, logs-only in SHADOW.
 * Pass the transaction client when the create runs in a transaction
 * (with lockOrganization) so the count matches the insert snapshot.
 */
export async function assertQuota(
  workspaceId: string,
  key: EntitlementKey,
  increment = 1,
  client: EntitlementDbClient = prisma,
): Promise<void> {
  const resolved = await resolveWorkspaceEntitlements(workspaceId, client);
  assertWorkspaceAvailable(resolved);
  const evaluation = await evaluateQuota(resolved, workspaceId, key, increment, client);
  if (!evaluation.allowed && resolved.mode !== "SHADOW") {
    throw quotaError(resolved, key, evaluation);
  }
}

/** Organization-level variant (workspace creation: no workspace yet). */
export async function assertQuotaForOrganization(
  organizationId: string,
  key: EntitlementKey,
  increment = 1,
  client: EntitlementDbClient = prisma,
): Promise<void> {
  const resolved = await resolveOrganizationEntitlements(organizationId, client);
  assertWorkspaceAvailable(resolved);
  const evaluation = await evaluateQuota(resolved, undefined, key, increment, client);
  if (!evaluation.allowed && resolved.mode !== "SHADOW") {
    throw quotaError(resolved, key, evaluation);
  }
}

/**
 * Seat check for adding a user to an organization OUTSIDE the invite
 * flow (admin creates a workspace with a new owner, or transfers
 * workspace ownership to someone new to the org). Those paths create
 * a WorkspaceMember row directly, so without this they would add a
 * seat past members.max. A user who already holds a seat in the org,
 * or whose email already holds a pending invitation (which reserves
 * a seat), consumes nothing new — same rule as inviteMember.
 * Caller must hold lockOrganization inside the same transaction.
 */
export async function assertOrgSeatForUser(
  organizationId: string,
  userId: string,
  tx: Prisma.TransactionClient,
): Promise<void> {
  const memberInOrg = await tx.workspaceMember.findFirst({
    where: { userId, workspace: { organizationId } },
    select: { id: true },
  });
  if (memberInOrg) return;
  const user = await tx.user.findUnique({
    where: { id: userId },
    select: { email: true },
  });
  const pendingInOrg = user
    ? await tx.invitation.findFirst({
        where: {
          workspace: { organizationId },
          email: { equals: user.email, mode: "insensitive" },
          status: "PENDING",
          expiresAt: { gt: new Date() },
        },
        select: { id: true },
      })
    : null;
  await assertQuotaForOrganization(
    organizationId,
    "members.max",
    pendingInOrg ? 0 : 1,
    tx,
  );
}

export interface FeatureEvaluation {
  /** True when the action may proceed (feature on, or SHADOW mode). */
  allowed: boolean;
  enabled: boolean;
  mode: EnforcementMode;
}

async function evaluateFeature(
  resolved: { organizationId: string; mode: EnforcementMode; effective: EffectiveEntitlements },
  workspaceId: string | undefined,
  key: EntitlementKey,
): Promise<FeatureEvaluation> {
  const enabled = resolved.effective.values[key] === true;
  if (!enabled && resolved.mode === "SHADOW") {
    logShadowViolation({
      organizationId: resolved.organizationId,
      workspaceId,
      key,
      limit: false,
    });
  }
  return { allowed: enabled || resolved.mode === "SHADOW", enabled, mode: resolved.mode };
}

/**
 * Non-throwing feature check for degradable behavior (e.g. store
 * grounding: off → knowledge-only, not an error). SHADOW allows and
 * logs; SOFT/HARD report enabled=false so the caller degrades.
 */
export async function checkFeature(
  workspaceId: string,
  key: EntitlementKey,
): Promise<FeatureEvaluation> {
  const resolved = await resolveWorkspaceEntitlements(workspaceId);
  // Unavailable workspace: degrade like feature-off (no store
  // grounding, no automation) instead of throwing at read paths.
  if (resolved.unavailableReason) {
    return { allowed: false, enabled: false, mode: resolved.mode };
  }
  return evaluateFeature(resolved, workspaceId, key);
}

/** Assert a feature is in the plan. Blocks in SOFT/HARD, logs in SHADOW. */
export async function requireFeature(
  workspaceId: string,
  key: EntitlementKey,
  client: EntitlementDbClient = prisma,
): Promise<void> {
  const resolved = await resolveWorkspaceEntitlements(workspaceId, client);
  assertWorkspaceAvailable(resolved);
  const evaluation = await evaluateFeature(resolved, workspaceId, key);
  if (!evaluation.allowed) {
    const label = ENTITLEMENT_REGISTRY[key].label;
    throw new AppError(
      `${label} is not included in your ${planName(resolved.effective)}. ` +
        `Contact Nepal Tech to upgrade.`,
      "FEATURE_NOT_IN_PLAN",
      403,
    );
  }
}

/**
 * Lifecycle restriction gate (HARD mode only): READ_ONLY and
 * SUSPENDED subscriptions cannot perform `action`. SOFT never
 * restricts by status; SHADOW logs and allows.
 */
export async function assertNotRestricted(
  workspaceId: string,
  action: string,
  client: EntitlementDbClient = prisma,
): Promise<void> {
  const resolved = await resolveWorkspaceEntitlements(workspaceId, client);
  assertWorkspaceAvailable(resolved);
  const status = resolved.effective.subscription?.status;
  if (status !== "READ_ONLY" && status !== "SUSPENDED") return;
  if (resolved.mode === "SHADOW") {
    logShadowViolation({
      organizationId: resolved.organizationId,
      workspaceId,
      key: "subscription.status",
      status,
      action,
    });
    return;
  }
  if (resolved.mode !== "HARD") return;
  throw new AppError(
    status === "SUSPENDED"
      ? `Your subscription is suspended, so ${action} is unavailable. Contact Nepal Tech to reactivate your account.`
      : `Your subscription is read-only because payment is overdue, so ${action} is unavailable. Contact Nepal Tech to restore full access.`,
    "SUBSCRIPTION_RESTRICTED",
    403,
  );
}

/** Outbound sends: the lifecycle gate with send-specific wording. */
export async function assertSubscriptionAllowsSending(
  workspaceId: string,
): Promise<void> {
  return assertNotRestricted(workspaceId, "sending messages");
}

/**
 * Conversations/month gate for outbound replies (Jeet, 2026-12-13).
 * Counts distinct conversations with non-system message activity in
 * the current Asia/Kathmandu calendar month across the org.
 * Inbound is NEVER gated. A reply inside a conversation already
 * counted this month always works; only a reply that would make a
 * NEW conversation active beyond the limit blocks (SOFT/HARD;
 * SHADOW logs only). Check-then-send race accepted, like AI quota.
 */
export async function assertConversationReplyAllowed(
  workspaceId: string,
  conversationId: string,
): Promise<void> {
  const resolved = await resolveWorkspaceEntitlements(workspaceId);
  assertWorkspaceAvailable(resolved);
  const limit = resolved.effective.values["conversations.monthly.max"];
  if (typeof limit !== "number") return; // unlimited
  const monthStart = kathmanduMonthStart();
  const alreadyCounted = await prisma.message.findFirst({
    where: {
      conversationId,
      type: { notIn: ["SYSTEM", "PRIVATE_NOTE"] },
      createdAt: { gte: monthStart },
    },
    select: { id: true },
  });
  if (alreadyCounted) return;
  const usage = await countActiveConversations(
    resolved.organizationId,
    monthStart,
  );
  if (usage < limit) return;
  if (resolved.mode === "SHADOW") {
    logShadowViolation({
      organizationId: resolved.organizationId,
      workspaceId,
      key: "conversations.monthly.max",
      usage,
      limit,
    });
    return;
  }
  throw new AppError(
    `Your ${planName(resolved.effective)} includes ${limit.toLocaleString("en-US")} conversations per month ` +
      `and ${usage.toLocaleString("en-US")} are already active this month. ` +
      `Incoming messages are still being captured, and replies in this month's conversations still work — ` +
      `contact Nepal Tech to upgrade for more conversations.`,
    "PLAN_LIMIT_EXCEEDED",
    403,
  );
}

/**
 * Channel-connect gate: lifecycle restriction + channels.max quota.
 * Reconnecting an existing channel row (same workspace/provider/
 * external account) never consumes a new slot. The dev-only MOCK
 * provider is excluded from the count and from quota checks.
 */
export async function assertChannelConnectAllowed(
  workspaceId: string,
  provider: string,
  externalAccountId?: string,
  actorUserId?: string,
): Promise<void> {
  await assertNotRestricted(workspaceId, "connecting channels");
  if (provider === "MOCK") return;
  // Duplicate-identity guard (lib/channel-identity): the same Page /
  // account / number / bot / mailbox active in another workspace
  // would silently swallow this workspace's inbound. Checked before
  // quota — it is the more specific, actionable error. Runs even on
  // same-workspace reconnect so legacy duplicates surface instead of
  // refreshing credentials into a still-broken routing state.
  if (externalAccountId) {
    await assertChannelNotConnectedElsewhere({
      actorUserId,
      workspaceId,
      provider,
      externalAccountId,
    });
  }
  if (externalAccountId) {
    const existing = await prisma.channel.findUnique({
      where: {
        workspaceId_provider_externalAccountId: {
          workspaceId,
          provider: provider as never,
          externalAccountId,
        },
      },
      select: { id: true, status: true },
    });
    // A live row reconnects in place. A DISCONNECTED row was not
    // counted, so reviving it consumes a slot again.
    if (existing && existing.status !== "DISCONNECTED") return;
  }
  await assertQuota(workspaceId, "channels.max", 1);
}

/**
 * History retention cutoff for conversation lists: SOFT/HARD with a
 * finite history.retentionDays hides conversations whose last
 * message is older than the window. SHADOW never filters. Data is
 * never deleted — upgrading restores visibility.
 */
export async function getHistoryRetentionCutoff(
  workspaceId: string,
): Promise<Date | null> {
  const resolved = await resolveWorkspaceEntitlements(workspaceId);
  if (resolved.mode === "SHADOW") return null;
  const days = resolved.effective.values["history.retentionDays"];
  if (typeof days !== "number") return null;
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

export interface PlanBanner {
  kind: "past_due" | "read_only" | "suspended" | "usage_warning";
  message: string;
}

/**
 * Dashboard banner for the active workspace: lifecycle state first
 * (any mode — the status is real even in SHADOW), then ≥80% usage
 * warnings in SOFT/HARD. Null when there is nothing to say.
 */
export async function getWorkspacePlanBanner(
  workspaceId: string,
): Promise<PlanBanner | null> {
  const resolved = await resolveWorkspaceEntitlements(workspaceId);
  const subscription = resolved.effective.subscription;
  if (!subscription) return null;

  if (subscription.status === "SUSPENDED") {
    return {
      kind: "suspended",
      message:
        "Your subscription is suspended. Incoming messages are still being captured — contact Nepal Tech to reactivate your account.",
    };
  }
  if (subscription.status === "READ_ONLY") {
    return {
      kind: "read_only",
      message:
        "Your subscription is read-only because payment is overdue. You can read conversations, but sending and changes are paused — contact Nepal Tech to restore full access.",
    };
  }
  if (subscription.status === "PAST_DUE") {
    const grace = subscription.graceEndsAt;
    const daysLeft = grace
      ? Math.max(0, Math.ceil((grace.getTime() - Date.now()) / (24 * 60 * 60 * 1000)))
      : null;
    return {
      kind: "past_due",
      message:
        daysLeft !== null
          ? `Your payment is overdue. Full access continues for ${daysLeft} more day${daysLeft === 1 ? "" : "s"} — contact Nepal Tech to renew.`
          : "Your payment is overdue — contact Nepal Tech to renew and keep full access.",
    };
  }

  if (resolved.mode === "SHADOW") return null;
  const usage = await getOrganizationUsage(resolved.organizationId);
  const warnings: string[] = [];
  for (const key of Object.keys(usage.byKey) as EntitlementKey[]) {
    const limit = resolved.effective.values[key];
    const current = usage.byKey[key] ?? 0;
    if (typeof limit === "number" && limit > 0 && current / limit >= 0.8) {
      warnings.push(
        `${ENTITLEMENT_REGISTRY[key].label.toLowerCase()} ${formatQuantity(key, current)}/${formatQuantity(key, limit)}`,
      );
    }
  }
  if (warnings.length === 0) return null;
  return {
    kind: "usage_warning",
    message: `Approaching your ${planName(resolved.effective)} limits: ${warnings.join(", ")}. Contact Nepal Tech to upgrade before you hit the cap.`,
  };
}
