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
