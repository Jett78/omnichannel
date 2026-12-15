import { randomBytes } from "node:crypto";

import {
  assertNotRestricted,
  assertOrgSeatForUser,
  assertQuota,
  assertQuotaForOrganization,
  lockOrganization,
  resolveWorkspaceEntitlements,
} from "@/lib/entitlement-enforcement";
import { AppError } from "@/lib/errors";
import { getEnv } from "@/lib/env";
import { sendInvitationEmail } from "@/lib/mail";
import { canActOnMember } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { slugify } from "@/lib/slug";
import {
  createTeamSchema,
  createWorkspaceSchema,
  inviteMemberSchema,
  setTeamMembersSchema,
  updateTeamSchema,
  updateWorkspaceSchema,
  type CreateTeamInput,
  type CreateWorkspaceData,
  type InviteMemberInput,
  type SetTeamMembersInput,
  type UpdateTeamInput,
  type UpdateWorkspaceInput,
} from "@/lib/validations";
import { requireWorkspaceMembership, requireWorkspacePermission } from "@/lib/workspace-auth";
import {
  availableWorkspaceWhere,
  workspaceUnavailableReason,
} from "@/lib/workspace-availability";
import type { Prisma, Role } from "@/generated/prisma/client";

/**
 * Workspace service — the tenant root (Phase 2).
 *
 * EVERY method takes the acting userId and enforces membership +
 * role permissions server-side (lib/workspace-auth.ts). A workspaceId
 * on its own is never trusted.
 */

export { slugify };

/**
 * Make a team's membership exactly `memberIds` (Chatwoot-style sync):
 * every id must be a member of the workspace; rows not in the set are
 * removed and missing rows are created, in one transaction.
 */
async function syncTeamMembership(
  teamId: string,
  workspaceId: string,
  memberIds: string[],
): Promise<void> {
  const uniqueIds = [...new Set(memberIds)];
  if (uniqueIds.length > 0) {
    const found = await prisma.workspaceMember.count({
      where: { workspaceId, id: { in: uniqueIds } },
    });
    if (found !== uniqueIds.length) {
      throw AppError.badRequest("One or more selected people are not members of this workspace");
    }
  }
  await prisma.$transaction([
    prisma.teamMember.deleteMany({
      where: { teamId, ...(uniqueIds.length > 0 ? { workspaceMemberId: { notIn: uniqueIds } } : {}) },
    }),
    ...(uniqueIds.length > 0
      ? [
          prisma.teamMember.createMany({
            data: uniqueIds.map((workspaceMemberId) => ({ teamId, workspaceMemberId })),
            skipDuplicates: true,
          }),
        ]
      : []),
  ]);
}

/**
 * Workspace slug dedupe: base, then base-2, base-3, … Pass
 * excludeWorkspaceId on rename so a workspace never collides with
 * its own current slug.
 */
export async function uniqueWorkspaceSlug(
  client: Prisma.TransactionClient | typeof prisma,
  base: string,
  excludeWorkspaceId?: string,
): Promise<string> {
  let candidate = base;
  let suffix = 2;
  for (;;) {
    const taken = await client.workspace.findUnique({
      where: { slug: candidate },
      select: { id: true },
    });
    if (!taken || taken.id === excludeWorkspaceId) return candidate;
    candidate = `${base.slice(0, 44)}-${suffix}`;
    suffix += 1;
  }
}

async function uniqueSlug(base: string): Promise<string> {
  return uniqueWorkspaceSlug(prisma, base);
}

/** Organization slug dedupe (Phase B) — same scheme as workspace slugs. */
export async function uniqueOrganizationSlug(
  client: Prisma.TransactionClient | typeof prisma,
  base: string,
): Promise<string> {
  let candidate = base;
  let suffix = 2;
  while (
    await client.organization.findUnique({ where: { slug: candidate }, select: { id: true } })
  ) {
    candidate = `${base.slice(0, 44)}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

async function countOwners(workspaceId: string): Promise<number> {
  return prisma.workspaceMember.count({ where: { workspaceId, role: "OWNER" } });
}

export const workspaceService = {
  /** Workspaces the user belongs to (with their role in each). */
  async listWorkspacesForUser(userId: string) {
    return prisma.workspace.findMany({
      // Unavailable workspaces (deleted organization / suspended)
      // leave the switcher too.
      where: { members: { some: { userId } }, ...availableWorkspaceWhere },
      include: { members: { where: { userId }, select: { role: true } } },
      orderBy: { createdAt: "asc" },
    });
  },

  /** Backwards-compatible alias used by Phase 1 code. */
  async listForUser(userId: string) {
    return this.listWorkspacesForUser(userId);
  },

  /**
   * Create a workspace; the given user becomes OWNER. Slug
   * auto-generated + deduped.
   *
   * Phase B: every workspace belongs to an Organization. Provisioning
   * passes organizationId explicitly; when omitted (platform admin
   * creating directly, tests, seed-style flows) a dedicated
   * organization is created for the workspace in the same transaction,
   * mirroring the migration backfill.
   */
  async createWorkspace(
    userId: string,
    rawInput: CreateWorkspaceData,
    organizationId?: string,
  ) {
    const input = createWorkspaceSchema.parse(rawInput);
    const slug = await uniqueSlug(input.slug ? slugify(input.slug) : slugify(input.name));
    const workspace = await prisma.$transaction(async (tx) => {
      let orgId = organizationId;
      if (orgId) {
        // Phase D: workspaces.max for the organization (count +
        // create serialized on the org row lock). A freshly
        // auto-created organization below has no subscription, so it
        // is SHADOW by definition and needs no check.
        await lockOrganization(tx, orgId);
        await assertQuotaForOrganization(orgId, "workspaces.max", 1, tx);
        // The owner membership created below is also a seat: an
        // owner new to the organization must fit members.max, not
        // just workspaces.max (admin provisioning included — grant
        // an override to raise the limit).
        await assertOrgSeatForUser(orgId, userId, tx);
      }
      if (!orgId) {
        const organization = await tx.organization.create({
          data: { name: input.name, slug: await uniqueOrganizationSlug(tx, slug) },
        });
        orgId = organization.id;
      }
      const created = await tx.workspace.create({
        data: {
          organizationId: orgId,
          name: input.name,
          slug,
          timezone: input.timezone,
          members: { create: { userId, role: "OWNER" } },
        },
      });
      await tx.auditLog.create({
        data: {
          workspaceId: created.id,
          actorId: userId,
          action: "workspace.created",
          entity: "Workspace",
          entityId: created.id,
        },
      });
      return created;
    });
    return workspace;
  },

  /** Backwards-compatible alias (Phase 1 signature order). */
  async create(ownerUserId: string, rawInput: CreateWorkspaceData) {
    return this.createWorkspace(ownerUserId, rawInput);
  },

  /** Fetch one workspace — only if the user is a member. */
  async getWorkspaceForUser(userId: string, workspaceId: string) {
    await requireWorkspaceMembership(userId, workspaceId);
    const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId } });
    if (!workspace) throw AppError.notFound("Workspace not found");
    return workspace;
  },

  /** Backwards-compatible alias (Phase 1 signature order). */
  async getForMember(workspaceId: string, userId: string) {
    return this.getWorkspaceForUser(userId, workspaceId);
  },

  /** Guard used by other tenant-scoped services. */
  async assertMember(workspaceId: string, userId: string): Promise<void> {
    await requireWorkspaceMembership(userId, workspaceId);
  },

  async updateWorkspace(userId: string, workspaceId: string, rawInput: UpdateWorkspaceInput) {
    await requireWorkspacePermission(userId, workspaceId, "workspace.update");
    const input = updateWorkspaceSchema.parse(rawInput);
    const updated = await prisma.workspace.update({
      where: { id: workspaceId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
        ...(input.settings !== undefined
          ? { settings: input.settings as object }
          : {}),
      },
    });
    await prisma.auditLog.create({
      data: {
        workspaceId,
        actorId: userId,
        action: "workspace.updated",
        entity: "Workspace",
        entityId: workspaceId,
      },
    });
    return updated;
  },

  /**
   * Permanently delete a workspace and everything in it. OWNER-only:
   * the `workspace.delete` permission is granted to no other role
   * (lib/permissions.ts) — Jeet's rule, checked 2026-11-27, is that
   * only the owner may delete a workspace. Every child table's FK to
   * Workspace is ON DELETE CASCADE (verified against the live
   * schema), and grandchildren cascade through their parents, so the
   * single delete removes members, channels, conversations, messages
   * and settings with it. No audit row is written — it would cascade
   * away with the workspace in the same statement.
   */
  async deleteWorkspace(userId: string, workspaceId: string) {
    await requireWorkspacePermission(userId, workspaceId, "workspace.delete");
    await prisma.workspace.delete({ where: { id: workspaceId } });
  },

  async listMembers(userId: string, workspaceId: string) {
    await requireWorkspacePermission(userId, workspaceId, "members.view");
    return prisma.workspaceMember.findMany({
      where: { workspaceId },
      include: {
        user: { select: { id: true, name: true, email: true, image: true } },
        teamMemberships: {
          include: { team: { select: { id: true, name: true } } },
          orderBy: { createdAt: "asc" },
        },
      },
      orderBy: { createdAt: "asc" },
    });
  },

  /** Invite by email → Invitation row + accept link (dev mailer logs it). */
  async inviteMember(userId: string, workspaceId: string, rawInput: InviteMemberInput) {
    const actor = await requireWorkspacePermission(userId, workspaceId, "members.invite");
    const input = inviteMemberSchema.parse(rawInput);
    if (input.role === "OWNER" && actor.role !== "OWNER") {
      throw AppError.forbidden("Only an owner can invite another owner");
    }
    const email = input.email.toLowerCase();
    const existingMember = await prisma.workspaceMember.findFirst({
      where: { workspaceId, user: { email } },
    });
    if (existingMember) throw AppError.badRequest("That person is already a member");

    const token = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });

    const invitation = await prisma.$transaction(async (tx) => {
      // Phase D: lifecycle restriction + seat quota. Seat usage =
      // distinct members + pending invitations across the org; a
      // re-invite to an email that already holds a seat or a pending
      // invitation in the org consumes no new seat.
      await lockOrganization(tx, workspace.organizationId);
      await assertNotRestricted(workspaceId, "inviting members", tx);
      const orgWorkspaceIds = (
        await tx.workspace.findMany({
          where: { organizationId: workspace.organizationId },
          select: { id: true },
        })
      ).map((w) => w.id);
      const [memberInOrg, pendingInOrg] = await Promise.all([
        tx.workspaceMember.findFirst({
          where: { workspaceId: { in: orgWorkspaceIds }, user: { email } },
          select: { id: true },
        }),
        tx.invitation.findFirst({
          where: {
            workspaceId: { in: orgWorkspaceIds },
            email,
            status: "PENDING",
            expiresAt: { gt: new Date() },
          },
          select: { id: true },
        }),
      ]);
      await assertQuota(
        workspaceId,
        "members.max",
        memberInOrg || pendingInOrg ? 0 : 1,
        tx,
      );
      await tx.invitation.updateMany({
        where: { workspaceId, email, status: "PENDING" },
        data: { status: "REVOKED" },
      });
      const created = await tx.invitation.create({
        data: {
          workspaceId,
          email,
          role: input.role,
          token,
          invitedById: userId,
          expiresAt,
        },
      });
      await tx.auditLog.create({
        data: {
          workspaceId,
          actorId: userId,
          action: "member.invited",
          entity: "Invitation",
          entityId: created.id,
          meta: { email, role: input.role },
        },
      });
      return created;
    });

    const inviteUrl = `${getEnv().APP_URL}/accept-invite?token=${token}`;
    await sendInvitationEmail(email, inviteUrl, workspace.name);
    return { invitation, inviteUrl };
  },

  /** Pending (unexpired) invitations for the Team page. */
  async listInvitations(userId: string, workspaceId: string) {
    await requireWorkspacePermission(userId, workspaceId, "members.invite");
    return prisma.invitation.findMany({
      where: { workspaceId, status: "PENDING", expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        email: true,
        role: true,
        expiresAt: true,
        createdAt: true,
        invitedBy: { select: { name: true } },
      },
    });
  },

  /** Revoke a pending invitation (its accept link stops working). */
  async revokeInvitation(userId: string, workspaceId: string, invitationId: string) {
    await requireWorkspacePermission(userId, workspaceId, "members.invite");
    const invitation = await prisma.invitation.findFirst({
      where: { id: invitationId, workspaceId },
    });
    if (!invitation) throw AppError.notFound("Invitation not found");
    if (invitation.status !== "PENDING") {
      throw AppError.badRequest(`Invitation is already ${invitation.status.toLowerCase()}`);
    }
    const updated = await prisma.invitation.update({
      where: { id: invitationId },
      data: { status: "REVOKED" },
    });
    await prisma.auditLog.create({
      data: {
        workspaceId,
        actorId: userId,
        action: "member.invite_revoked",
        entity: "Invitation",
        entityId: invitationId,
        meta: { email: invitation.email },
      },
    });
    return updated;
  },

  /** Accept an invitation. The signed-in user's email must match the invite. */
  async acceptInvitation(userId: string, token: string) {
    const invitation = await prisma.invitation.findUnique({ where: { token } });
    if (!invitation || invitation.status !== "PENDING") {
      throw AppError.badRequest("This invitation is no longer valid");
    }
    if (invitation.expiresAt < new Date()) {
      await prisma.invitation.update({
        where: { id: invitation.id },
        data: { status: "EXPIRED" },
      });
      throw AppError.badRequest("This invitation has expired");
    }
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw AppError.unauthorized("You must be signed in");
    if (user.email.toLowerCase() !== invitation.email.toLowerCase()) {
      throw AppError.forbidden("This invitation was sent to a different email address");
    }
    // No joining an unavailable workspace (deleted organization /
    // suspended workspace); the invitation stays PENDING so it works
    // again after a restore/resume.
    const workspace = await prisma.workspace.findUnique({
      where: { id: invitation.workspaceId },
      select: { suspendedAt: true, organization: { select: { deletedAt: true } } },
    });
    if (!workspace || workspaceUnavailableReason(workspace)) {
      throw AppError.badRequest("This invitation is no longer valid");
    }
    const already = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: invitation.workspaceId, userId } },
    });
    if (already) {
      await prisma.invitation.update({
        where: { id: invitation.id },
        data: { status: "ACCEPTED" },
      });
      return { workspaceId: invitation.workspaceId, alreadyMember: true as const };
    }
    await prisma.$transaction(async (tx) => {
      await tx.workspaceMember.create({
        data: { workspaceId: invitation.workspaceId, userId, role: invitation.role },
      });
      await tx.invitation.update({
        where: { id: invitation.id },
        data: { status: "ACCEPTED" },
      });
      await tx.auditLog.create({
        data: {
          workspaceId: invitation.workspaceId,
          actorId: userId,
          action: "member.joined",
          entity: "WorkspaceMember",
          entityId: userId,
        },
      });
    });
    return { workspaceId: invitation.workspaceId, alreadyMember: false as const };
  },

  /**
   * Pending, unexpired invitations addressed to this user's own email.
   * Used to route newly signed-up invitees to their invitation instead of
   * the create-a-workspace onboarding. The token is included so the client
   * can accept through the normal token flow — it is only ever returned to
   * the authenticated owner of the invited email address.
   */
  async listPendingInvitationsForUser(userId: string) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    if (!user) throw AppError.unauthorized("You must be signed in");
    return prisma.invitation.findMany({
      where: {
        email: { equals: user.email, mode: "insensitive" },
        status: "PENDING",
        expiresAt: { gt: new Date() },
        workspace: availableWorkspaceWhere,
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        role: true,
        token: true,
        expiresAt: true,
        createdAt: true,
        workspace: { select: { id: true, name: true } },
        invitedBy: { select: { name: true } },
      },
    });
  },

  /**
   * Public preview of an invitation for the /accept-invite landing page.
   * The token itself is the credential — anyone holding the email link
   * can see which workspace and email it belongs to. Returns null for an
   * unknown token; `valid` is false for accepted/revoked/expired ones.
   */
  async getInvitationPreview(token: string) {
    const invitation = await prisma.invitation.findUnique({
      where: { token },
      select: {
        email: true,
        role: true,
        status: true,
        expiresAt: true,
        workspace: {
          select: {
            name: true,
            suspendedAt: true,
            organization: { select: { deletedAt: true } },
          },
        },
        invitedBy: { select: { name: true } },
      },
    });
    if (!invitation) return null;
    return {
      valid:
        invitation.status === "PENDING" &&
        invitation.expiresAt > new Date() &&
        !workspaceUnavailableReason(invitation.workspace),
      status: invitation.status,
      email: invitation.email,
      role: invitation.role,
      expiresAt: invitation.expiresAt.toISOString(),
      workspaceName: invitation.workspace.name,
      invitedByName: invitation.invitedBy?.name ?? null,
    };
  },

  async updateMemberRole(
    actorId: string,
    workspaceId: string,
    memberId: string,
    role: Role,
  ) {
    const actor = await requireWorkspacePermission(actorId, workspaceId, "members.updateRole");
    const target = await prisma.workspaceMember.findFirst({
      where: { id: memberId, workspaceId },
    });
    if (!target) throw AppError.notFound("Member not found");
    if (!canActOnMember(actor.role, target.role)) {
      throw AppError.forbidden("You cannot change the role of a member with an equal or higher role");
    }
    if (role !== "OWNER" && target.role === "OWNER" && (await countOwners(workspaceId)) <= 1) {
      throw AppError.badRequest("A workspace must keep at least one owner");
    }
    if (role === "OWNER" && actor.role !== "OWNER") {
      throw AppError.forbidden("Only an owner can promote someone to owner");
    }
    const updated = await prisma.workspaceMember.update({
      where: { id: memberId },
      data: { role },
    });
    await prisma.auditLog.create({
      data: {
        workspaceId,
        actorId,
        action: "member.role_updated",
        entity: "WorkspaceMember",
        entityId: memberId,
        meta: { from: target.role, to: role },
      },
    });
    return updated;
  },

  async removeMember(actorId: string, workspaceId: string, memberId: string) {
    const actor = await requireWorkspacePermission(actorId, workspaceId, "members.remove");
    const target = await prisma.workspaceMember.findFirst({
      where: { id: memberId, workspaceId },
    });
    if (!target) throw AppError.notFound("Member not found");
    const isSelf = target.userId === actorId;
    if (!isSelf && !canActOnMember(actor.role, target.role)) {
      throw AppError.forbidden("You cannot remove a member with an equal or higher role");
    }
    if (target.role === "OWNER" && (await countOwners(workspaceId)) <= 1) {
      throw AppError.badRequest("The last owner cannot be removed — transfer ownership first");
    }
    await prisma.workspaceMember.delete({ where: { id: memberId } });
    await prisma.auditLog.create({
      data: {
        workspaceId,
        actorId,
        action: "member.removed",
        entity: "WorkspaceMember",
        entityId: memberId,
        meta: { removedUserId: target.userId, role: target.role },
      },
    });
    return { removed: true as const };
  },

  // ─── Teams (Chatwoot-style: many-to-many membership) ─────────────────

  async listTeams(userId: string, workspaceId: string) {
    await requireWorkspaceMembership(userId, workspaceId);
    return prisma.team.findMany({
      where: { workspaceId },
      include: {
        teamMembers: {
          include: {
            member: {
              select: {
                id: true,
                role: true,
                user: { select: { id: true, name: true, email: true, image: true } },
              },
            },
          },
          orderBy: { createdAt: "asc" },
        },
      },
      orderBy: { createdAt: "asc" },
    });
  },

  async createTeam(userId: string, workspaceId: string, rawInput: CreateTeamInput) {
    await requireWorkspacePermission(userId, workspaceId, "teams.manage");
    const input = createTeamSchema.parse(rawInput);
    const existing = await prisma.team.findUnique({
      where: { workspaceId_name: { workspaceId, name: input.name } },
    });
    if (existing) throw AppError.badRequest(`A team named "${input.name}" already exists`);
    // Phase D: teams.max, count + create serialized on the org lock.
    const { organizationId } = await resolveWorkspaceEntitlements(workspaceId);
    const team = await prisma.$transaction(async (tx) => {
      await lockOrganization(tx, organizationId);
      await assertQuota(workspaceId, "teams.max", 1, tx);
      return tx.team.create({
        data: {
          workspaceId,
          name: input.name,
          description: input.description,
          allowAutoAssign: input.allowAutoAssign ?? true,
        },
      });
    });
    if (input.memberIds && input.memberIds.length > 0) {
      await syncTeamMembership(team.id, workspaceId, input.memberIds);
    }
    return team;
  },

  async updateTeam(
    userId: string,
    workspaceId: string,
    teamId: string,
    rawInput: UpdateTeamInput,
  ) {
    await requireWorkspacePermission(userId, workspaceId, "teams.manage");
    const input = updateTeamSchema.parse(rawInput);
    const team = await prisma.team.findFirst({ where: { id: teamId, workspaceId } });
    if (!team) throw AppError.notFound("Team not found");
    if (input.name && input.name !== team.name) {
      const conflict = await prisma.team.findUnique({
        where: { workspaceId_name: { workspaceId, name: input.name } },
      });
      if (conflict) throw AppError.badRequest(`A team named "${input.name}" already exists`);
    }
    return prisma.team.update({
      where: { id: teamId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.allowAutoAssign !== undefined
          ? { allowAutoAssign: input.allowAutoAssign }
          : {}),
      },
    });
  },

  /** Replace a team's membership with exactly the given member set. */
  async setTeamMembers(
    userId: string,
    workspaceId: string,
    teamId: string,
    rawInput: SetTeamMembersInput,
  ) {
    await requireWorkspacePermission(userId, workspaceId, "teams.manage");
    const input = setTeamMembersSchema.parse(rawInput);
    const team = await prisma.team.findFirst({ where: { id: teamId, workspaceId } });
    if (!team) throw AppError.notFound("Team not found");
    await syncTeamMembership(teamId, workspaceId, input.memberIds);
    return { updated: true as const };
  },

  async deleteTeam(userId: string, workspaceId: string, teamId: string) {
    await requireWorkspacePermission(userId, workspaceId, "teams.manage");
    const team = await prisma.team.findFirst({ where: { id: teamId, workspaceId } });
    if (!team) throw AppError.notFound("Team not found");
    await prisma.team.delete({ where: { id: teamId } });
    return { deleted: true as const };
  },
};
