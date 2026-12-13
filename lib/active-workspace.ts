import { cookies } from "next/headers";

import { prisma } from "@/lib/prisma";
import { availableWorkspaceWhere } from "@/lib/workspace-availability";
import type { Workspace } from "@/generated/prisma/client";

export const ACTIVE_WORKSPACE_COOKIE = "uoi-active-workspace";

/**
 * The user's active workspace: the cookie-selected workspace when the
 * user is still a member of it, otherwise their first workspace,
 * otherwise null (→ onboarding).
 */
export async function getActiveWorkspace(userId: string): Promise<Workspace | null> {
  const cookieStore = await cookies();
  const cookieWorkspaceId = cookieStore.get(ACTIVE_WORKSPACE_COOKIE)?.value;

  // Unavailable workspaces (soft-deleted organization, suspended
  // workspace) are inaccessible until restored/resumed — never
  // resolve one as active.
  if (cookieWorkspaceId) {
    const fromCookie = await prisma.workspace.findFirst({
      where: {
        id: cookieWorkspaceId,
        members: { some: { userId } },
        ...availableWorkspaceWhere,
      },
    });
    if (fromCookie) return fromCookie;
  }

  return prisma.workspace.findFirst({
    where: { members: { some: { userId } }, ...availableWorkspaceWhere },
    orderBy: { createdAt: "asc" },
  });
}

export async function getActiveWorkspaceId(userId: string): Promise<string | null> {
  const workspace = await getActiveWorkspace(userId);
  return workspace?.id ?? null;
}

/**
 * Why a user has no usable workspace — drives the zero-access screen
 * copy (app/onboarding). "being set up" is only true for a user who
 * was never added anywhere; a suspended workspace or a soft-deleted
 * organization must say so instead.
 */
export type WorkspaceAccessState =
  | { state: "active" }
  | { state: "none" }
  | { state: "suspended"; workspaceNames: string[] }
  | { state: "org-deleted"; workspaceNames: string[] };

export async function getWorkspaceAccessState(
  userId: string,
): Promise<WorkspaceAccessState> {
  const memberships = await prisma.workspaceMember.findMany({
    where: { userId },
    select: {
      workspace: {
        select: {
          name: true,
          suspendedAt: true,
          organization: { select: { deletedAt: true } },
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });
  if (memberships.length === 0) return { state: "none" };

  const suspendedNames: string[] = [];
  const orgDeletedNames: string[] = [];
  for (const { workspace } of memberships) {
    if (workspace.organization.deletedAt) orgDeletedNames.push(workspace.name);
    else if (workspace.suspendedAt) suspendedNames.push(workspace.name);
    else return { state: "active" };
  }
  // Mixed unavailable: suspension is the reversible, expected-to-return
  // state, so it wins the message over org deletion.
  if (suspendedNames.length > 0) {
    return { state: "suspended", workspaceNames: suspendedNames };
  }
  return { state: "org-deleted", workspaceNames: orgDeletedNames };
}
