import { randomBytes } from "node:crypto";

import {
  clampPageSize,
  matchingOrganizationIds,
  matchingWorkspaceIds,
  normalizeAdminSearch,
  resolvePage,
  type AdminSort,
} from "@/lib/admin-list";
import { auth } from "@/lib/auth";
import { getEnv } from "@/lib/env";
import { AppError } from "@/lib/errors";
import {
  sendAccountDeletedEmail,
  sendPlatformAdminChangedEmail,
  sendSetPasswordEmail,
} from "@/lib/mail";
import {
  assertOrgSeatForUser,
  lockOrganization,
} from "@/lib/entitlement-enforcement";
import {
  ENTITLEMENT_REGISTRY,
  getEffectiveEntitlementsForOrganizations,
  normalizeEntitlementValue,
} from "@/lib/entitlements";
import { logPlatformAction, type PlatformAdmin } from "@/lib/platform-admin";
import { prisma } from "@/lib/prisma";
import {
  adminUpdateWorkspaceSchema,
  createAdminUserSchema,
  createOrganizationSchema,
  createOrganizationWorkspaceSchema,
  deleteOrganizationSchema,
  deleteUserSchema,
  onboardCustomerSchema,
  purgeOrganizationSchema,
  suspendWorkspaceSchema,
  type AdminUpdateWorkspaceInput,
  type CreateAdminUserInput,
  type CreateOrganizationInput,
  type CreateOrganizationWorkspaceInput,
  type DeleteOrganizationInput,
  type DeleteUserInput,
  type OnboardCustomerInput,
  type PurgeOrganizationInput,
  type SuspendWorkspaceInput,
} from "@/lib/validations";
import { platformPlansService } from "@/services/platform-plans.service";
import {
  slugify,
  uniqueOrganizationSlug,
  uniqueWorkspaceSlug,
  workspaceService,
} from "@/services/workspace.service";
import type { Prisma } from "@/generated/prisma/client";

/**
 * Platform provisioning (Phase B) — everything the superadmin does to
 * onboard a customer, in one place:
 *
 *   createOrganization → createUserByAdmin (set-password email)
 *                      → createWorkspaceForOrganization (owner = user)
 *
 * Self-serve sign-up is closed (see validateUserInfo in lib/auth.ts),
 * so this service plus workspace invitations are the only ways an
 * account comes to exist. Every action writes a PlatformAuditLog row.
 *
 * Callers MUST have passed requirePlatformAdminApi/Page first — the
 * `admin` argument is the already-verified actor, used for audit.
 */

/** Set-password links live 7 days, like workspace invitations. */
const SET_PASSWORD_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Wrong-password throttle for password-gated admin actions
 * (organization soft delete, permanent purge, and platform-admin
 * grant/revoke share the bucket). The routes
 * verify the password through Better Auth's server API, which
 * bypasses Better Auth's HTTP rate limiter, so attempts are capped
 * here: 5 failures per admin per 15 minutes. In-memory (per instance)
 * — a speed bump against brute force with a stolen session, not a
 * distributed limiter; the session + platform-admin flag are still
 * required before a password can even be tried.
 */
const ADMIN_PASSWORD_MAX_FAILURES = 5;
const ADMIN_PASSWORD_WINDOW_MS = 15 * 60 * 1000;
const adminPasswordFailures = new Map<string, number[]>();

function assertAdminPasswordAttemptsAllowed(adminId: string): void {
  const now = Date.now();
  const recent = (adminPasswordFailures.get(adminId) ?? []).filter(
    (at) => now - at < ADMIN_PASSWORD_WINDOW_MS,
  );
  adminPasswordFailures.set(adminId, recent);
  if (recent.length >= ADMIN_PASSWORD_MAX_FAILURES) {
    throw new AppError(
      "Too many incorrect password attempts. Wait 15 minutes and try again.",
      "TOO_MANY_ATTEMPTS",
      429,
    );
  }
}

function recordAdminPasswordFailure(adminId: string): void {
  const recent = adminPasswordFailures.get(adminId) ?? [];
  recent.push(Date.now());
  adminPasswordFailures.set(adminId, recent);
}

/**
 * Verify the acting admin's OWN account password for a sensitive
 * admin action (organization soft delete / permanent purge /
 * platform-admin grant or revoke), through Better
 * Auth's server API against their session — never a hand-rolled hash
 * compare. Shared throttle bucket: failures on any action count
 * toward the same 5-per-15-minutes cap. Wrong password throws 403
 * INVALID_PASSWORD with the caller's "nothing happened" message.
 */
async function verifyAdminPassword(
  admin: PlatformAdmin,
  password: string,
  requestHeaders: Headers,
  failureMessage: string,
): Promise<void> {
  assertAdminPasswordAttemptsAllowed(admin.id);
  let passwordOk = false;
  try {
    const result = await auth.api.verifyPassword({
      body: { password },
      headers: requestHeaders,
    });
    passwordOk = result.status === true;
  } catch {
    // Better Auth throws INVALID_PASSWORD (also when the account has
    // no credential password at all) — same outward answer either way.
    passwordOk = false;
  }
  if (!passwordOk) {
    recordAdminPasswordFailure(admin.id);
    throw new AppError(failureMessage, "INVALID_PASSWORD", 403);
  }
  adminPasswordFailures.delete(admin.id);
}

/** Fields the admin Users tables need — shared by admins + page. */
const adminUserSelect = {
  id: true,
  name: true,
  email: true,
  emailVerified: true,
  isPlatformAdmin: true,
  createdAt: true,
  _count: { select: { memberships: true } },
  // Existence of a credential password only — never load the hash
  // itself into the list path.
  accounts: {
    where: { providerId: "credential", password: { not: null } },
    select: { id: true },
    take: 1,
  },
} as const;

type AdminUserRecord = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  isPlatformAdmin: boolean;
  createdAt: Date;
  _count: { memberships: number };
  accounts: { id: string }[];
};

/**
 * Shape user rows for the admin Users tables. Distinct workspace
 * roles come from ONE grouped query scoped to the given users (a
 * page, or the capped admin list) — never by loading every
 * membership row of every listed user.
 */
async function toAdminUserRows(users: AdminUserRecord[]) {
  const roleRows =
    users.length === 0
      ? []
      : await prisma.workspaceMember.groupBy({
          by: ["userId", "role"],
          where: { userId: { in: users.map((user) => user.id) } },
        });
  const rolesByUser = new Map<string, string[]>();
  for (const row of roleRows) {
    const roles = rolesByUser.get(row.userId) ?? [];
    roles.push(row.role);
    rolesByUser.set(row.userId, roles);
  }
  const roleOrder = ["OWNER", "ADMIN", "AGENT", "VIEWER"];
  return users.map((user) => ({
    id: user.id,
    name: user.name,
    email: user.email,
    emailVerified: user.emailVerified,
    isPlatformAdmin: user.isPlatformAdmin,
    createdAt: user.createdAt,
    workspaceCount: user._count.memberships,
    roles: (rolesByUser.get(user.id) ?? []).sort(
      (a, b) => roleOrder.indexOf(a) - roleOrder.indexOf(b),
    ),
    // Admin-created users have no credential account until they set
    // a password — that is exactly who "resend set-password" is for.
    hasPassword: user.accounts.length > 0,
  }));
}

export const platformProvisioningService = {
  /**
   * One page of organizations for the admin list (20/page).
   * Server-side search (organization/workspace name+slug; deleted
   * view also matches deletedByEmail), subscription-status filter
   * (incl. NO_PLAN and the DELETED view) and plan-name filter — all
   * in the database query, count with the same conditions. Nested
   * workspaces, member counts and plan badges are loaded for the
   * page's organizations only.
   */
  async listOrganizationsPage(
    input: {
      search?: string;
      status?: string;
      plan?: string;
      page?: number;
      pageSize?: number;
    },
    currentAdminId?: string,
  ) {
    const pageSize = clampPageSize(input.pageSize);
    const search = normalizeAdminSearch(input.search);
    const status = input.status ?? "ALL";
    const plan = input.plan ?? "ALL";
    const deletedView = status === "DELETED";

    // Trigram UNION prefilter when selective (see lib/admin-list);
    // plain OR fallback for unselective terms.
    const matchedOrgIds = search ? await matchingOrganizationIds(search) : null;
    const searchWhere: Prisma.OrganizationWhereInput = !search
      ? {}
      : matchedOrgIds
        ? deletedView
          ? {
              OR: [
                { id: { in: matchedOrgIds } },
                { deletedByEmail: { contains: search, mode: "insensitive" as const } },
              ],
            }
          : { id: { in: matchedOrgIds } }
        : {
            OR: [
              { name: { contains: search, mode: "insensitive" } },
              { slug: { contains: search, mode: "insensitive" } },
              {
                workspaces: {
                  some: {
                    OR: [
                      { name: { contains: search, mode: "insensitive" } },
                      { slug: { contains: search, mode: "insensitive" } },
                    ],
                  },
                },
              },
              ...(deletedView
                ? [{ deletedByEmail: { contains: search, mode: "insensitive" as const } }]
                : []),
            ],
          };
    // "Current" subscription = the one non-CANCELLED row (plan changes
    // cancel the previous row), so a status/plan match on any
    // non-CANCELLED subscription is a match on the current one.
    const statusWhere: Prisma.OrganizationWhereInput =
      deletedView || status === "ALL"
        ? {}
        : status === "NO_PLAN"
          ? { subscriptions: { none: { status: { not: "CANCELLED" } } } }
          : {
              subscriptions: {
                some: {
                  status: status as Prisma.EnumSubscriptionStatusFilter["equals"],
                },
              },
            };
    const planWhere: Prisma.OrganizationWhereInput =
      plan === "ALL"
        ? {}
        : plan === "NO_PLAN"
          ? { subscriptions: { none: { status: { not: "CANCELLED" } } } }
          : {
              subscriptions: {
                some: {
                  status: { not: "CANCELLED" },
                  plan: { name: plan },
                },
              },
            };
    const scopeWhere: Prisma.OrganizationWhereInput = deletedView
      ? { deletedAt: { not: null } }
      : { deletedAt: null };
    const where: Prisma.OrganizationWhereInput = {
      ...scopeWhere,
      ...searchWhere,
      ...statusWhere,
      ...planWhere,
    };

    // Filtered total (same WHERE as the page) + ONE aggregate pass
    // for the scope totals / no-plan flag + the bounded plan names.
    // hasNoPlan is about ALIVE organizations (the filter it drives
    // only exists in the alive view).
    const [total, scopeRows, noPlanRows, planRows] = await Promise.all([
      prisma.organization.count({ where }),
      prisma.$queryRaw<Array<{ alive: bigint; deleted: bigint }>>`
        SELECT
          count(*) FILTER (WHERE "deletedAt" IS NULL)::bigint AS alive,
          count(*) FILTER (WHERE "deletedAt" IS NOT NULL)::bigint AS deleted
        FROM "Organization"`,
      // EXISTS stops at the first alive no-plan organization —
      // never an anti-join over every organization per request.
      prisma.$queryRaw<Array<{ exists: boolean }>>`
        SELECT EXISTS (
          SELECT 1 FROM "Organization" o
          WHERE o."deletedAt" IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM "Subscription" s
              WHERE s."organizationId" = o.id AND s.status <> 'CANCELLED'
            )
        ) AS exists`,
      // Plans are bounded by nature — the filter dropdown loads names.
      prisma.plan.findMany({
        distinct: ["name"],
        orderBy: { name: "asc" },
        select: { name: true },
      }),
    ]);
    const aliveTotal = Number(scopeRows[0]?.alive ?? 0);
    const deletedTotal = Number(scopeRows[0]?.deleted ?? 0);
    const { page, totalPages, skip } = resolvePage(total, input.page, pageSize);
    const meta = {
      total,
      page,
      pageSize,
      totalPages,
      scopeTotal: deletedView ? deletedTotal : aliveTotal,
      aliveTotal,
      deletedTotal,
      planNames: planRows.map((row) => row.name),
      hasNoPlan: noPlanRows[0]?.exists ?? false,
      view: deletedView ? ("deleted" as const) : ("alive" as const),
    };

    if (deletedView) {
      const organizations = await prisma.organization.findMany({
        where,
        orderBy: [{ deletedAt: "desc" }, { id: "desc" }],
        skip,
        take: pageSize,
        select: {
          id: true,
          name: true,
          slug: true,
          createdAt: true,
          deletedAt: true,
          deletedByEmail: true,
          _count: { select: { workspaces: true } },
          subscriptions: {
            where: { status: { not: "CANCELLED" as const } },
            orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }],
            take: 1,
            select: { status: true, plan: { select: { name: true } } },
          },
        },
      });
      // Channel/conversation totals (permanent-delete dialog),
      // aggregated per organization in SQL for this page only — the
      // workspace rows themselves are never loaded.
      const organizationIds = organizations.map((o) => o.id);
      const [channelRows, conversationRows] =
        organizationIds.length === 0
          ? [[], []]
          : await Promise.all([
              prisma.$queryRaw<Array<{ organizationId: string; count: bigint }>>`
                SELECT w."organizationId" AS "organizationId", count(*)::bigint AS count
                FROM "Channel" ch
                JOIN "Workspace" w ON w.id = ch."workspaceId"
                WHERE w."organizationId" = ANY(${organizationIds})
                GROUP BY w."organizationId"`,
              prisma.$queryRaw<Array<{ organizationId: string; count: bigint }>>`
                SELECT w."organizationId" AS "organizationId", count(*)::bigint AS count
                FROM "Conversation" c
                JOIN "Workspace" w ON w.id = c."workspaceId"
                WHERE w."organizationId" = ANY(${organizationIds})
                GROUP BY w."organizationId"`,
            ]);
      const countRows = organizationIds.map((organizationId) => ({
        organizationId,
        channels:
          channelRows.find((row) => row.organizationId === organizationId)?.count ?? BigInt(0),
        conversations:
          conversationRows.find((row) => row.organizationId === organizationId)
            ?.count ?? BigInt(0),
      }));
      const countsByOrg = new Map(countRows.map((row) => [row.organizationId, row]));
      return {
        ...meta,
        items: organizations.map((organization) => ({
          id: organization.id,
          name: organization.name,
          slug: organization.slug,
          createdAt: organization.createdAt,
          deletedAt: organization.deletedAt,
          deletedByEmail: organization.deletedByEmail,
          workspaceCount: organization._count.workspaces,
          channelCount: Number(countsByOrg.get(organization.id)?.channels ?? 0),
          conversationCount: Number(
            countsByOrg.get(organization.id)?.conversations ?? 0,
          ),
          planName: organization.subscriptions[0]?.plan.name ?? null,
          planStatus: organization.subscriptions[0]?.status ?? null,
        })),
      };
    }

    // Nested workspaces are capped per organization so one huge
    // tenant cannot blow up the page payload; workspaceCount stays
    // the true total (_count) and workspacesTruncated says honestly
    // when the nested list is partial (the Workspaces page, filtered
    // by organization, is the full list).
    const NESTED_WORKSPACE_CAP = 50;
    const organizations = await prisma.organization.findMany({
      where,
      // Newest first — a just-created organization lands at the top.
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip,
      take: pageSize,
      select: {
        id: true,
        name: true,
        slug: true,
        createdAt: true,
        _count: { select: { workspaces: true } },
        subscriptions: {
          where: { status: { not: "CANCELLED" as const } },
          orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }],
          take: 1,
          select: { status: true, plan: { select: { name: true } } },
        },
        workspaces: {
          select: {
            id: true,
            name: true,
            slug: true,
            createdAt: true,
            suspendedAt: true,
            suspendedByEmail: true,
            suspensionReason: true,
            members: {
              where: { role: "OWNER" },
              select: { user: { select: { id: true, email: true, name: true } } },
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
              take: 1,
            },
            _count: { select: { members: true, channels: true } },
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: NESTED_WORKSPACE_CAP,
        },
      },
    });
    const organizationIds = organizations.map((o) => o.id);
    // Member totals + acting-admin membership, aggregated per
    // organization in SQL for the page only (correct even when the
    // nested workspace list is capped). Effective entitlements
    // (batched, page-only) so the Add-workspace form can show usage
    // vs the plan's workspaces.max and disable creation at the cap
    // in SOFT/HARD (SHADOW/no-plan never blocks).
    const [effectiveByOrg, memberRows, adminOrgRows] = await Promise.all([
      getEffectiveEntitlementsForOrganizations(organizationIds),
      organizationIds.length === 0
        ? Promise.resolve([] as Array<{ organizationId: string; members: bigint }>)
        : prisma.$queryRaw<Array<{ organizationId: string; members: bigint }>>`
            SELECT w."organizationId" AS "organizationId",
                   count(*)::bigint AS members
            FROM "WorkspaceMember" m
            JOIN "Workspace" w ON w.id = m."workspaceId"
            WHERE w."organizationId" = ANY(${organizationIds})
            GROUP BY w."organizationId"`,
      currentAdminId && organizationIds.length > 0
        ? prisma.$queryRaw<Array<{ organizationId: string }>>`
            SELECT DISTINCT w."organizationId" AS "organizationId"
            FROM "WorkspaceMember" m
            JOIN "Workspace" w ON w.id = m."workspaceId"
            WHERE m."userId" = ${currentAdminId}
              AND w."organizationId" = ANY(${organizationIds})`
        : Promise.resolve([] as Array<{ organizationId: string }>),
    ]);
    const membersByOrg = new Map(
      memberRows.map((row) => [row.organizationId, Number(row.members)]),
    );
    const adminOrganizationIds = new Set(adminOrgRows.map((row) => row.organizationId));
    return {
      ...meta,
      items: organizations.map((organization) => ({
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        createdAt: organization.createdAt,
        // Warn before an admin deletes an organization they belong to.
        currentAdminIsMember: adminOrganizationIds.has(organization.id),
        workspaceCount: organization._count.workspaces,
        workspacesTruncated:
          organization._count.workspaces > organization.workspaces.length,
        memberCount: membersByOrg.get(organization.id) ?? 0,
        planName: organization.subscriptions[0]?.plan.name ?? null,
        planStatus: organization.subscriptions[0]?.status ?? null,
        // Effective workspaces.max (plan + overrides; null =
        // unlimited) + enforcement mode for the Add-workspace form.
        // No subscription → SHADOW semantics, never blocks.
        workspaceLimit: (() => {
          const effective = effectiveByOrg.get(organization.id);
          if (!effective?.subscription) return null;
          const value = effective.values["workspaces.max"];
          return typeof value === "number" ? value : null;
        })(),
        enforcementMode:
          effectiveByOrg.get(organization.id)?.subscription?.enforcementMode ?? "SHADOW",
        workspaces: organization.workspaces.map((workspace) => ({
          id: workspace.id,
          name: workspace.name,
          slug: workspace.slug,
          createdAt: workspace.createdAt,
          suspendedAt: workspace.suspendedAt,
          suspendedByEmail: workspace.suspendedByEmail,
          suspensionReason: workspace.suspensionReason,
          owner: workspace.members[0]?.user ?? null,
          memberCount: workspace._count.members,
          channelCount: workspace._count.channels,
        })),
      })),
    };
  },

  /**
   * Organization-picker search: at most
   * `limit` (default/cap 10) alive organizations by name/slug, plus
   * the full match total for the "keep typing" hint.
   */
  async searchOrganizations(input: { q?: string; limit?: number }) {
    const limit = Math.min(10, Math.max(1, Math.floor(input.limit ?? 10) || 10));
    const q = normalizeAdminSearch(input.q);
    const where: Prisma.OrganizationWhereInput = {
      deletedAt: null,
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: "insensitive" as const } },
              { slug: { contains: q, mode: "insensitive" as const } },
            ],
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      prisma.organization.count({ where }),
      prisma.organization.findMany({
        where,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: limit,
        select: { id: true, name: true, slug: true },
      }),
    ]);
    return { items, total };
  },

  async createOrganization(admin: PlatformAdmin, rawInput: CreateOrganizationInput) {
    const input = createOrganizationSchema.parse(rawInput);
    const slug = await uniqueOrganizationSlug(prisma, slugify(input.name));
    const organization = await prisma.organization.create({
      data: { name: input.name, slug },
    });
    await logPlatformAction(admin, "organization.created", {
      targetType: "organization",
      targetId: organization.id,
      metadata: { name: organization.name, slug: organization.slug },
    });
    return organization;
  },

  /**
   * Soft-delete an organization (password-confirmed). Data is
   * kept; access is cut everywhere deletedAt is checked (workspace
   * membership, active workspace, enforcement, webhook/gmail/widget
   * inbound, automation, outbound delivery, lifecycle sweep, admin
   * lists/analytics). Restorable via
   * restoreOrganization.
   *
   * The password is the acting admin's OWN account password, verified
   * through Better Auth's server API against their session — never a
   * hand-rolled hash compare. Wrong password deletes nothing.
   * Already-deleted → 409; unknown id → 404.
   */
  async deleteOrganization(
    admin: PlatformAdmin,
    organizationId: string,
    rawInput: DeleteOrganizationInput,
    requestHeaders: Headers,
  ) {
    const input = deleteOrganizationSchema.parse(rawInput);
    const organization = await prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, name: true, slug: true, deletedAt: true },
    });
    if (!organization) throw AppError.notFound("Organization not found");
    if (organization.deletedAt) {
      throw new AppError(
        `Organization "${organization.name}" is already deleted`,
        "ORGANIZATION_ALREADY_DELETED",
        409,
      );
    }

    await verifyAdminPassword(
      admin,
      input.password,
      requestHeaders,
      "Incorrect password — the organization was not deleted.",
    );

    const deleted = await prisma.organization.update({
      where: { id: organization.id },
      data: { deletedAt: new Date(), deletedByEmail: admin.email },
      select: { id: true, name: true, slug: true, deletedAt: true },
    });
    await logPlatformAction(admin, "organization.deleted", {
      targetType: "organization",
      targetId: organization.id,
      metadata: { name: organization.name, slug: organization.slug },
    });
    return deleted;
  },

  /**
   * Restore a soft-deleted organization: access returns exactly as
   * before (memberships, channels, subscription untouched). No
   * password — restore is non-destructive. Not deleted → 409.
   */
  async restoreOrganization(admin: PlatformAdmin, organizationId: string) {
    const organization = await prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, name: true, slug: true, deletedAt: true },
    });
    if (!organization) throw AppError.notFound("Organization not found");
    if (!organization.deletedAt) {
      throw new AppError(
        `Organization "${organization.name}" is not deleted`,
        "ORGANIZATION_NOT_DELETED",
        409,
      );
    }
    const restored = await prisma.organization.update({
      where: { id: organization.id },
      data: { deletedAt: null, deletedByEmail: null },
      select: { id: true, name: true, slug: true },
    });
    await logPlatformAction(admin, "organization.restored", {
      targetType: "organization",
      targetId: organization.id,
      metadata: { name: organization.name, slug: organization.slug },
    });
    return restored;
  },

  /**
   * Permanently delete a SOFT-DELETED organization and everything
   * under it (password-confirmed, irreversible). Alive organization
   * → 409 (soft-delete first, so purge is always a deliberate second
   * step); unknown id → 404; wrong password deletes nothing.
   *
   * FK-safe order in one transaction, every delete scoped to this
   * organization, deletedAt re-checked inside the transaction:
   * Subscription → Workspace (members, channels, conversations,
   * messages, teams, KB, automation, webhooks all cascade from
   * Workspace) → Organization (entitlement overrides cascade).
   * User accounts remain — only their memberships
   * in these workspaces go. The PlatformAuditLog row survives: it
   * has no organization FK.
   *
   * Purging DB rows does not unsubscribe provider webhooks (e.g.
   * Meta) — the org's channels already stopped processing at soft
   * delete, and any later provider event for a missing channel is
   * ignored by the webhook pipeline.
   */
  async purgeOrganization(
    admin: PlatformAdmin,
    organizationId: string,
    rawInput: PurgeOrganizationInput,
    requestHeaders: Headers,
  ) {
    const input = purgeOrganizationSchema.parse(rawInput);
    const organization = await prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, name: true, slug: true, deletedAt: true },
    });
    if (!organization) throw AppError.notFound("Organization not found");
    if (!organization.deletedAt) {
      throw new AppError(
        `Organization "${organization.name}" is not deleted — soft-delete it first, then delete it permanently.`,
        "ORGANIZATION_NOT_SOFT_DELETED",
        409,
      );
    }

    await verifyAdminPassword(
      admin,
      input.password,
      requestHeaders,
      "Incorrect password — the organization was not permanently deleted.",
    );

    const counts = await prisma.$transaction(async (tx) => {
      // Re-check inside the transaction: a restore racing the purge
      // must win, never purge a live organization.
      const current = await tx.organization.findUnique({
        where: { id: organization.id },
        select: { deletedAt: true },
      });
      if (!current) throw AppError.notFound("Organization not found");
      if (!current.deletedAt) {
        throw new AppError(
          `Organization "${organization.name}" is not deleted — soft-delete it first, then delete it permanently.`,
          "ORGANIZATION_NOT_SOFT_DELETED",
          409,
        );
      }
      const subscriptions = await tx.subscription.deleteMany({
        where: { organizationId: organization.id },
      });
      const workspaces = await tx.workspace.deleteMany({
        where: { organizationId: organization.id },
      });
      await tx.organization.delete({ where: { id: organization.id } });
      return {
        subscriptions: subscriptions.count,
        workspaces: workspaces.count,
      };
    });

    await logPlatformAction(admin, "organization.purged", {
      targetType: "organization",
      targetId: organization.id,
      metadata: { name: organization.name, slug: organization.slug, counts },
    });
    return { id: organization.id, name: organization.name, counts };
  },

  /**
   * Create a workspace under an organization with an existing user as
   * OWNER. Reuses workspaceService.createWorkspace (slug dedupe,
   * membership, workspace audit row) with the organization pinned.
   */
  async createWorkspaceForOrganization(
    admin: PlatformAdmin,
    organizationId: string,
    rawInput: CreateOrganizationWorkspaceInput,
  ) {
    const input = createOrganizationWorkspaceSchema.parse(rawInput);
    const organization = await prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, name: true, deletedAt: true },
    });
    // A deleted organization is gone for provisioning purposes —
    // restore it first.
    if (!organization || organization.deletedAt) {
      throw AppError.notFound("Organization not found");
    }
    const owner = await prisma.user.findUnique({
      where: { id: input.ownerUserId },
      select: { id: true, email: true },
    });
    if (!owner) throw AppError.badRequest("The selected owner does not exist");

    const workspace = await workspaceService.createWorkspace(
      owner.id,
      { name: input.name },
      organization.id,
    );
    await logPlatformAction(admin, "workspace.created", {
      targetType: "workspace",
      targetId: workspace.id,
      metadata: {
        name: workspace.name,
        slug: workspace.slug,
        organizationId: organization.id,
        organizationName: organization.name,
        ownerUserId: owner.id,
        ownerEmail: owner.email,
      },
    });
    return workspace;
  },

  /**
   * One-form onboarding: organization + owner account + workspace in a
   * single call, reusing the three provisioning steps above (same slug
   * dedupe, set-password email, audit rows).
   *
   * If an account with the owner email already exists it is reused as
   * owner and no set-password email is sent — the response says which
   * happened (`owner.created` / `owner.emailSent`).
   *
   * The steps can't share one transaction (workspace creation runs its
   * own, and the set-password email is a side effect), so a failure
   * part-way returns a clear partial-state error naming what was
   * already created instead of leaving silent half-state.
   */
  async onboardCustomer(admin: PlatformAdmin, rawInput: OnboardCustomerInput) {
    const input = onboardCustomerSchema.parse(rawInput);
    // Validate the optional plan BEFORE creating anything, so a bad
    // plan id never leaves a half-onboarded customer behind.
    if (input.planId) {
      const plan = await prisma.plan.findUnique({
        where: { id: input.planId },
        select: {
          id: true,
          code: true,
          version: true,
          name: true,
          status: true,
          entitlements: { select: { key: true, value: true } },
        },
      });
      if (!plan) throw AppError.badRequest("Plan does not exist");
      if (plan.status !== "PUBLISHED") {
        throw AppError.badRequest(
          `Plan ${plan.code} v${plan.version} is ${plan.status} — only PUBLISHED plans can be assigned`,
        );
      }
      // Onboarding creates 1 workspace + 1 owner seat BEFORE the
      // plan is assigned, so a plan that allows neither must be
      // rejected up front — otherwise the org would start life
      // already over its HARD limit. Missing entitlement rows fall
      // back to registry defaults (0), same as enforcement.
      for (const key of ["workspaces.max", "members.max"] as const) {
        const row = plan.entitlements.find((entry) => entry.key === key);
        const value = row
          ? normalizeEntitlementValue(key, row.value)
          : ENTITLEMENT_REGISTRY[key].default;
        if (typeof value === "number" && value < 1) {
          throw new AppError(
            `The ${plan.name} plan includes ${value} ${ENTITLEMENT_REGISTRY[key].label.toLowerCase()}, ` +
              `so onboarding (1 workspace, 1 owner seat) would exceed it. ` +
              `Pick a different plan, or onboard without a plan and grant an override first.`,
            "PLAN_LIMIT_EXCEEDED",
            403,
          );
        }
      }
    }
    const email = input.ownerEmail.toLowerCase();
    // Case-insensitive: an older account stored with mixed-case email
    // must be reused, not twinned by a second lowercase row that owns
    // the workspace while the person signs in to the first account.
    const existingOwner = await prisma.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      select: {
        id: true,
        name: true,
        email: true,
        accounts: {
          where: { providerId: "credential" },
          select: { password: true },
          take: 1,
        },
      },
    });

    const organization = await this.createOrganization(admin, {
      name: input.organizationName,
    });

    let owner: { id: string; name: string; email: string };
    let ownerCreated = false;
    let emailSent: boolean | null = null;
    try {
      if (existingOwner) {
        owner = existingOwner;
        // Reused account that never set a password (created earlier
        // by an admin, invite never finished): without a link the
        // owner cannot sign in at all, so send the set-password
        // email exactly like a fresh account.
        if (!existingOwner.accounts[0]?.password) {
          try {
            await this.sendSetPasswordLink(existingOwner);
            emailSent = true;
          } catch (error) {
            emailSent = false;
            console.error(
              `[provisioning] set-password email failed for ${existingOwner.email}`,
              error,
            );
          }
        }
      } else {
        const created = await this.createUserByAdmin(admin, {
          name: input.ownerName,
          email,
        });
        owner = created;
        ownerCreated = true;
        emailSent = created.emailSent;
      }
    } catch (error) {
      throw new AppError(
        `Organization "${organization.name}" was created, but the owner account could not be: ${
          error instanceof Error ? error.message : "unknown error"
        } Create the user on the Users page, then add the workspace from the organization card.`,
        "ONBOARD_PARTIAL",
        500,
      );
    }

    let workspace;
    try {
      workspace = await this.createWorkspaceForOrganization(admin, organization.id, {
        name: input.workspaceName,
        ownerUserId: owner.id,
      });
    } catch (error) {
      throw new AppError(
        `Organization "${organization.name}" and owner account ${owner.email} are ready, but workspace creation failed: ${
          error instanceof Error ? error.message : "unknown error"
        } Add the workspace from the organization card below.`,
        "ONBOARD_PARTIAL",
        500,
      );
    }

    // Optional plan assignment with the paid duration the admin
    // picked (1/4/5 months or a custom expiry date).
    let subscription: {
      planName: string;
      billingInterval: string;
      currentPeriodEnd: Date | null;
    } | null = null;
    if (input.planId) {
      try {
        const assigned = await platformPlansService.assignSubscription(admin, {
          organizationId: organization.id,
          planId: input.planId,
          billingInterval: input.billingInterval ?? "YEAR",
          currentPeriodEnd: input.currentPeriodEnd,
          enforcementMode: "HARD",
        });
        subscription = {
          planName: assigned.plan.name,
          billingInterval: assigned.billingInterval,
          currentPeriodEnd: assigned.currentPeriodEnd,
        };
      } catch (error) {
        throw new AppError(
          `Organization "${organization.name}", owner account ${owner.email} and workspace "${workspace.name}" are ready, but the plan could not be assigned: ${
            error instanceof Error ? error.message : "unknown error"
          } Assign it from Admin → Subscriptions.`,
          "ONBOARD_PARTIAL",
          500,
        );
      }
    }

    await logPlatformAction(admin, "customer.onboarded", {
      targetType: "organization",
      targetId: organization.id,
      metadata: {
        organizationName: organization.name,
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        ownerUserId: owner.id,
        ownerEmail: owner.email,
        ownerCreated,
        emailSent,
        planId: input.planId ?? null,
        currentPeriodEnd: subscription?.currentPeriodEnd?.toISOString() ?? null,
      },
    });

    return {
      organization: { id: organization.id, name: organization.name, slug: organization.slug },
      owner: { ...owner, created: ownerCreated, emailSent },
      workspace: { id: workspace.id, name: workspace.name, slug: workspace.slug },
      subscription,
    };
  },

  /**
   * Edit a workspace from the admin console: name and/or owner.
   * The slug is not editable — on rename it auto-derives from the
   * new name (slugify + dedupe excluding self, same scheme as
   * create: base, base-2, …); name unchanged keeps the slug.
   * A changed slug breaks widget embeds/links using the old one —
   * the dialog warns with the derived slug before saving.
   * Owner change: the new owner gets OWNER membership (created or
   * upgraded) and every previous owner is demoted to ADMIN, in one
   * transaction, so the workspace always has exactly the chosen
   * owner. A workspace in a soft-deleted organization is 404 —
   * restore the organization first.
   */
  async updateWorkspace(
    admin: PlatformAdmin,
    workspaceId: string,
    rawInput: AdminUpdateWorkspaceInput,
  ) {
    const input = adminUpdateWorkspaceSchema.parse(rawInput);
    const workspace = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: {
        id: true,
        name: true,
        slug: true,
        organizationId: true,
        organization: { select: { name: true, deletedAt: true } },
        members: {
          where: { role: "OWNER" },
          select: { userId: true, user: { select: { email: true } } },
          orderBy: { createdAt: "asc" },
        },
      },
    });
    if (!workspace || workspace.organization.deletedAt) {
      throw AppError.notFound("Workspace not found");
    }

    let newOwner: { id: string; email: string } | null = null;
    if (input.ownerUserId !== undefined) {
      newOwner = await prisma.user.findUnique({
        where: { id: input.ownerUserId },
        select: { id: true, email: true },
      });
      if (!newOwner) throw AppError.badRequest("The selected owner does not exist");
    }

    const changedFields: string[] = [];
    const nameChanges = input.name !== undefined && input.name !== workspace.name;
    if (nameChanges) changedFields.push("name");
    const ownerChanges =
      newOwner !== null &&
      !(workspace.members.length === 1 && workspace.members[0]?.userId === newOwner.id);
    if (ownerChanges) changedFields.push("owner");

    const updated = await prisma.$transaction(async (tx) => {
      if (newOwner && ownerChanges) {
        // Ownership transfer to someone new to the org creates a
        // membership row directly — it must fit members.max like
        // any other seat (previous owners stay as ADMIN, so no
        // seat is freed). Serialized on the org lock.
        await lockOrganization(tx, workspace.organizationId);
        await assertOrgSeatForUser(workspace.organizationId, newOwner.id, tx);
      }
      // Slug follows the name: derive + dedupe (excluding self)
      // inside the transaction. Name unchanged → slug untouched,
      // even if a legacy slug no longer matches the name.
      const derivedSlug =
        nameChanges && input.name !== undefined
          ? await uniqueWorkspaceSlug(tx, slugify(input.name), workspace.id)
          : workspace.slug;
      if (derivedSlug !== workspace.slug) changedFields.push("slug");
      const row = await tx.workspace.update({
        where: { id: workspace.id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(derivedSlug !== workspace.slug ? { slug: derivedSlug } : {}),
        },
        select: { id: true, name: true, slug: true, suspendedAt: true },
      });
      if (newOwner && ownerChanges) {
        // Previous owners keep access as ADMIN; the chosen owner is
        // created or upgraded to OWNER. Order matters not — the
        // demotion excludes the new owner.
        await tx.workspaceMember.updateMany({
          where: {
            workspaceId: workspace.id,
            role: "OWNER",
            userId: { not: newOwner.id },
          },
          data: { role: "ADMIN" },
        });
        await tx.workspaceMember.upsert({
          where: { workspaceId_userId: { workspaceId: workspace.id, userId: newOwner.id } },
          create: { workspaceId: workspace.id, userId: newOwner.id, role: "OWNER" },
          update: { role: "OWNER" },
        });
      }
      return row;
    });

    await logPlatformAction(admin, "workspace.updated", {
      targetType: "workspace",
      targetId: workspace.id,
      metadata: {
        organizationId: workspace.organizationId,
        organizationName: workspace.organization.name,
        changedFields,
        ...(changedFields.includes("name")
          ? { nameFrom: workspace.name, nameTo: updated.name }
          : {}),
        ...(changedFields.includes("slug")
          ? { slugFrom: workspace.slug, slugTo: updated.slug }
          : {}),
        ...(ownerChanges && newOwner
          ? {
              ownerFrom: workspace.members.map((member) => member.user.email),
              ownerTo: newOwner.email,
            }
          : {}),
      },
    });
    return { ...updated, owner: newOwner };
  },

  /**
   * Suspend a workspace: members lose access immediately, channels
   * stop processing/sending, automation/AI off — every gate checks
   * suspendedAt via lib/workspace-availability. Data is kept and
   * resume restores access exactly. No password (unlike org delete):
   * suspension is a routine, fully reversible admin action. Usage
   * counting is unchanged — a suspended workspace's members/channels
   * still count toward plan limits while its data is retained.
   * Already suspended → 409; deleted-org workspace → 404.
   */
  async suspendWorkspace(
    admin: PlatformAdmin,
    workspaceId: string,
    rawInput: SuspendWorkspaceInput,
  ) {
    const input = suspendWorkspaceSchema.parse(rawInput);
    const workspace = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: {
        id: true,
        name: true,
        slug: true,
        suspendedAt: true,
        organizationId: true,
        organization: { select: { name: true, deletedAt: true } },
      },
    });
    if (!workspace || workspace.organization.deletedAt) {
      throw AppError.notFound("Workspace not found");
    }
    if (workspace.suspendedAt) {
      throw new AppError(
        `Workspace "${workspace.name}" is already suspended`,
        "WORKSPACE_ALREADY_SUSPENDED",
        409,
      );
    }
    const suspended = await prisma.workspace.update({
      where: { id: workspace.id },
      data: {
        suspendedAt: new Date(),
        suspendedByEmail: admin.email,
        suspensionReason: input.reason?.trim() ? input.reason.trim() : null,
      },
      select: { id: true, name: true, slug: true, suspendedAt: true },
    });
    await logPlatformAction(admin, "workspace.suspended", {
      targetType: "workspace",
      targetId: workspace.id,
      metadata: {
        name: workspace.name,
        slug: workspace.slug,
        organizationId: workspace.organizationId,
        organizationName: workspace.organization.name,
        reason: input.reason?.trim() ? input.reason.trim() : null,
      },
    });
    return suspended;
  },

  /** Resume a suspended workspace. Not suspended → 409. */
  async resumeWorkspace(admin: PlatformAdmin, workspaceId: string) {
    const workspace = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: {
        id: true,
        name: true,
        slug: true,
        suspendedAt: true,
        organizationId: true,
        organization: { select: { name: true, deletedAt: true } },
      },
    });
    if (!workspace || workspace.organization.deletedAt) {
      throw AppError.notFound("Workspace not found");
    }
    if (!workspace.suspendedAt) {
      throw new AppError(
        `Workspace "${workspace.name}" is not suspended`,
        "WORKSPACE_NOT_SUSPENDED",
        409,
      );
    }
    const resumed = await prisma.workspace.update({
      where: { id: workspace.id },
      data: { suspendedAt: null, suspendedByEmail: null, suspensionReason: null },
      select: { id: true, name: true, slug: true, suspendedAt: true },
    });
    await logPlatformAction(admin, "workspace.resumed", {
      targetType: "workspace",
      targetId: workspace.id,
      metadata: {
        name: workspace.name,
        slug: workspace.slug,
        organizationId: workspace.organizationId,
        organizationName: workspace.organization.name,
      },
    });
    return resumed;
  },

  /**
   * One page of workspaces across organizations (20/page),
   * server-side search by workspace/organization name+slug. Ordered
   * by organization name so the grouped-by-organization display
   * stays contiguous within the page.
   */
  async listWorkspacesPage(input: {
    search?: string;
    sort?: AdminSort;
    status?: string;
    organizationId?: string;
    page?: number;
    pageSize?: number;
  }) {
    const pageSize = clampPageSize(input.pageSize);
    const search = normalizeAdminSearch(input.search);
    const matchedWorkspaceIds = search
      ? await matchingWorkspaceIds(search)
      : null;
    const where: Prisma.WorkspaceWhereInput = {
      // Workspaces of soft-deleted organizations are hidden with them.
      organization: { deletedAt: null },
      ...(input.organizationId ? { organizationId: input.organizationId } : {}),
      ...(input.status === "ACTIVE"
        ? { suspendedAt: null }
        : input.status === "SUSPENDED"
          ? { suspendedAt: { not: null } }
          : {}),
      ...(search
        ? matchedWorkspaceIds
          ? { id: { in: matchedWorkspaceIds } }
          : {
              OR: [
                { name: { contains: search, mode: "insensitive" as const } },
                { slug: { contains: search, mode: "insensitive" as const } },
                {
                  organization: {
                    name: { contains: search, mode: "insensitive" as const },
                  },
                },
                {
                  organization: {
                    slug: { contains: search, mode: "insensitive" as const },
                  },
                },
              ],
            }
        : {}),
    };
    const total = await prisma.workspace.count({ where });
    const { page, totalPages, skip } = resolvePage(total, input.page, pageSize);
    const orderBy: Prisma.WorkspaceOrderByWithRelationInput[] =
      input.sort === "oldest"
        ? [{ createdAt: "asc" }, { id: "asc" }]
        : input.sort === "name_asc"
          ? [{ name: "asc" }, { id: "asc" }]
          : input.sort === "name_desc"
            ? [{ name: "desc" }, { id: "desc" }]
            : [{ createdAt: "desc" }, { id: "desc" }];
    const workspaces = await prisma.workspace.findMany({
      where,
      orderBy,
      skip,
      take: pageSize,
      select: {
        id: true,
        name: true,
        slug: true,
        createdAt: true,
        suspendedAt: true,
        suspendedByEmail: true,
        suspensionReason: true,
        organization: { select: { id: true, name: true, slug: true } },
        members: {
          where: { role: "OWNER" },
          select: { user: { select: { id: true, email: true, name: true } } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: 1,
        },
        _count: { select: { members: true, channels: true } },
      },
    });
    return {
      items: workspaces.map((workspace) => ({
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
        createdAt: workspace.createdAt,
        suspendedAt: workspace.suspendedAt,
        suspendedByEmail: workspace.suspendedByEmail,
        suspensionReason: workspace.suspensionReason,
        organization: workspace.organization,
        owner: workspace.members[0]?.user ?? null,
        memberCount: workspace._count.members,
        channelCount: workspace._count.channels,
      })),
      total,
      page,
      pageSize,
      totalPages,
    };
  },

  /**
   * Platform admins only — small by nature, loaded whole for the
   * Users page top section. Regular users are NEVER loaded whole:
   * listUsersPage/searchUsers below are the only list paths, so the
   * console stays fast with thousands of accounts.
   */
  async listPlatformAdmins() {
    // Bounded by nature (operators, not customers) but still capped
    // so a runaway grant can never turn this into a fetch-all.
    const users = await prisma.user.findMany({
      where: { isPlatformAdmin: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 500,
      select: adminUserSelect,
    });
    return toAdminUserRows(users);
  },

  /**
   * One page of NON-platform-admin users for the Users table.
   * Server-side search (name/email contains, insensitive), role
   * filter (holds the role in ANY workspace), count + skip/take.
   * Memberships are only loaded for the page's users (roles +
   * workspace count), never for the whole table.
   */
  async listUsersPage(input: {
    search?: string;
    role?: "ALL" | "OWNER" | "ADMIN" | "AGENT" | "VIEWER";
    page?: number;
    pageSize?: number;
  }) {
    const pageSize = Math.min(100, Math.max(1, Math.floor(input.pageSize ?? 20) || 20));
    const search = normalizeAdminSearch(input.search);
    const where = {
      isPlatformAdmin: false,
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: "insensitive" as const } },
              { email: { contains: search, mode: "insensitive" as const } },
            ],
          }
        : {}),
      ...(input.role && input.role !== "ALL"
        ? { memberships: { some: { role: input.role } } }
        : {}),
    };
    const total = await prisma.user.count({ where });
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(totalPages, Math.max(1, Math.floor(input.page ?? 1) || 1));
    const users = await prisma.user.findMany({
      where,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: adminUserSelect,
    });
    return { items: await toAdminUserRows(users), total, page, pageSize, totalPages };
  },

  /**
   * Owner-picker search: at most `limit` (default/cap 10) users by
   * name/email, plus the full match total for the "keep typing"
   * hint. Includes platform admins — they can own workspaces too.
   */
  async searchUsers(input: { q?: string; limit?: number }) {
    const limit = Math.min(10, Math.max(1, Math.floor(input.limit ?? 10) || 10));
    const q = normalizeAdminSearch(input.q);
    const where = q
      ? {
          OR: [
            { name: { contains: q, mode: "insensitive" as const } },
            { email: { contains: q, mode: "insensitive" as const } },
          ],
        }
      : {};
    const [total, items] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: limit,
        select: { id: true, name: true, email: true },
      }),
    ]);
    return { items, total };
  },

  /**
   * Hard-delete a user account (password-gated, same throttle
   * bucket as org delete/purge and platform-admin grant/revoke).
   * Guards: never yourself, never a platform admin (revoke first),
   * never the sole OWNER of a workspace (transfer ownership first —
   * the error names the workspaces). FK behavior (schema-verified,
   * no Restrict relations point at User): Session/Account/
   * WorkspaceMember/TeamMember/Notification/OAuthConnectionSession
   * cascade; Message.senderUserId, Conversation and
   * ConversationAssignment assignee, Invitation.invitedBy, AuditLog
   * and PlatformAuditLog actor SetNull — conversation history stays,
   * authorless. createdById-style fields are plain strings (no FK)
   * and stay as historical snapshots. The deleted-notice email is
   * attempted BEFORE the row is removed; failure never blocks.
   */
  async deleteUser(
    admin: PlatformAdmin,
    userId: string,
    rawInput: DeleteUserInput,
    requestHeaders: Headers,
  ) {
    const input = deleteUserSchema.parse(rawInput);
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        isPlatformAdmin: true,
        _count: { select: { memberships: true } },
        memberships: {
          where: { role: "OWNER" },
          select: {
            workspaceId: true,
            workspace: { select: { name: true } },
          },
        },
      },
    });
    if (!user) throw AppError.notFound("User not found");
    await verifyAdminPassword(
      admin,
      input.password,
      requestHeaders,
      "Incorrect password — the user was not deleted.",
    );
    if (user.id === admin.id) {
      throw new AppError("You cannot delete your own account.", "USER_DELETE_BLOCKED", 409);
    }
    if (user.isPlatformAdmin) {
      throw new AppError(
        "This user is a platform admin — revoke platform admin first, then delete.",
        "USER_DELETE_BLOCKED",
        409,
      );
    }
    if (user.memberships.length > 0) {
      // Sole owner = no OTHER owner membership on that workspace.
      const workspaceIds = user.memberships.map((m) => m.workspaceId);
      const otherOwners = await prisma.workspaceMember.groupBy({
        by: ["workspaceId"],
        where: { workspaceId: { in: workspaceIds }, role: "OWNER", userId: { not: user.id } },
      });
      const covered = new Set(otherOwners.map((m) => m.workspaceId));
      const soleOwned = user.memberships.filter((m) => !covered.has(m.workspaceId));
      if (soleOwned.length > 0) {
        const names =
          soleOwned
            .slice(0, 10)
            .map((m) => m.workspace.name)
            .join(", ") +
          (soleOwned.length > 10 ? ` and ${soleOwned.length - 10} more` : "");
        throw new AppError(
          `This user is the sole owner of: ${names}. Transfer ownership first (workspace Edit), then delete.`,
          "USER_DELETE_BLOCKED",
          409,
        );
      }
    }
    // Capture + notify before the row (and its address) is gone.
    let emailSent = true;
    try {
      await sendAccountDeletedEmail(user.email, user.name);
    } catch (error) {
      emailSent = false;
      console.error(`[provisioning] account-deleted email failed for ${user.email}`, error);
    }
    await prisma.user.delete({ where: { id: user.id } });
    await logPlatformAction(admin, "user.deleted", {
      targetType: "user",
      targetId: user.id,
      metadata: {
        email: user.email,
        name: user.name,
        workspaceCount: user._count.memberships,
        emailSent,
      },
    });
    return { id: user.id, email: user.email, emailSent };
  },

  /**
   * Create a customer account with NO password and email a
   * set-password link.
   *
   * The User row is written directly (not through Better Auth sign-up,
   * which the validateUserInfo gate in lib/auth.ts now rejects for
   * anyone without a pending invitation). The link reuses Better
   * Auth's reset-password machinery: a Verification row
   * `reset-password:<token>` → userId, consumed by POST
   * /api/auth/reset-password, which creates the credential account on
   * first use (verified in better-auth 1.7.25 resetCredentialPassword)
   * and — via onPasswordReset — marks the email verified, since
   * receiving the link proves ownership.
   */
  async createUserByAdmin(admin: PlatformAdmin, rawInput: CreateAdminUserInput) {
    const input = createAdminUserSchema.parse(rawInput);
    const email = input.email.toLowerCase();
    const existing = await prisma.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      select: { id: true },
    });
    if (existing) {
      throw AppError.badRequest(`An account with email ${email} already exists`);
    }
    const user = await prisma.user.create({
      data: { name: input.name, email, emailVerified: false },
    });
    // The account exists even if mail delivery fails — surface that
    // honestly (emailSent:false) instead of 500ing; the admin can
    // resend from the Users page.
    let emailSent = true;
    try {
      await this.sendSetPasswordLink(user);
    } catch (error) {
      emailSent = false;
      console.error(`[provisioning] set-password email failed for ${user.email}`, error);
    }
    await logPlatformAction(admin, "user.created", {
      targetType: "user",
      targetId: user.id,
      metadata: { email: user.email, name: user.name, emailSent },
    });
    return { id: user.id, name: user.name, email: user.email, emailSent };
  },

  /** Fresh set-password link for a user who never set one. */
  async resendSetPassword(admin: PlatformAdmin, userId: string) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        accounts: {
          where: { providerId: "credential" },
          select: { password: true },
          take: 1,
        },
      },
    });
    if (!user) throw AppError.notFound("User not found");
    if (user.accounts[0]?.password) {
      throw AppError.badRequest(
        "This user has already set a password — they can use Forgot password instead",
      );
    }
    await this.sendSetPasswordLink(user);
    await logPlatformAction(admin, "user.set_password_resent", {
      targetType: "user",
      targetId: user.id,
      metadata: { email: user.email },
    });
    return { id: user.id, email: user.email };
  },

  async sendSetPasswordLink(user: { id: string; name: string; email: string }): Promise<void> {
    const token = randomBytes(32).toString("base64url");
    await prisma.verification.create({
      data: {
        identifier: `reset-password:${token}`,
        value: user.id,
        expiresAt: new Date(Date.now() + SET_PASSWORD_TOKEN_TTL_MS),
      },
    });
    const url = `${getEnv().APP_URL}/reset-password?token=${encodeURIComponent(token)}`;
    await sendSetPasswordEmail(user.email, url, user.name);
  },

  /**
   * Grant/revoke the platform-admin flag, password-confirmed: the
   * acting superadmin re-enters their OWN account password (same
   * verify + throttle bucket as organization delete/purge), since
   * this flag is full access to every customer. The
   * last remaining admin can never be revoked (same guard as
   * scripts/make-platform-admin.ts) so the console can't lock
   * itself out. Self-revoke is allowed by the service when another
   * admin remains; the console UI disables it for the signed-in
   * admin (use another admin or the script).
   */
  async setPlatformAdmin(
    admin: PlatformAdmin,
    userId: string,
    isPlatformAdmin: boolean,
    password: string,
    requestHeaders: Headers,
  ) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true, isPlatformAdmin: true },
    });
    if (!user) throw AppError.notFound("User not found");
    await verifyAdminPassword(
      admin,
      password,
      requestHeaders,
      isPlatformAdmin
        ? "Incorrect password — platform admin was not granted."
        : "Incorrect password — platform admin was not revoked.",
    );
    if (user.isPlatformAdmin === isPlatformAdmin) {
      return {
        id: user.id,
        email: user.email,
        isPlatformAdmin: user.isPlatformAdmin,
        emailSent: false,
      };
    }
    if (!isPlatformAdmin) {
      const adminCount = await prisma.user.count({ where: { isPlatformAdmin: true } });
      if (adminCount <= 1) {
        throw AppError.badRequest("Cannot revoke the last platform admin");
      }
    }
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { isPlatformAdmin },
      select: { id: true, email: true, isPlatformAdmin: true },
    });
    // Notify the affected user; mail failure never blocks the change.
    let emailSent = true;
    try {
      await sendPlatformAdminChangedEmail(user.email, {
        name: user.name,
        granted: isPlatformAdmin,
        adminUrl: `${getEnv().APP_URL}/admin`,
        grantedByName: admin.name,
      });
    } catch (error) {
      emailSent = false;
      console.error(`[provisioning] platform-admin email failed for ${user.email}`, error);
    }
    await logPlatformAction(
      admin,
      isPlatformAdmin ? "platform_admin.granted" : "platform_admin.revoked",
      {
        targetType: "user",
        targetId: user.id,
        metadata: { email: user.email, via: "admin-console", emailSent },
      },
    );
    return { ...updated, emailSent };
  },
};
