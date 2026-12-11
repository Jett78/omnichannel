import { NextResponse } from "next/server";

import { apiError, requireApiUser } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { requireWorkspacePermission } from "@/lib/workspace-auth";
import { platformPlansService } from "@/services/platform-plans.service";

interface RouteContext {
  params: Promise<{ workspaceId: string }>;
}

/**
 * GET /api/workspaces/[workspaceId]/plan — the organization's plan,
 * effective entitlements and usage (Phase C shadow display).
 * OWNER/ADMIN only (workspace.update): billing info is not for agents.
 */
export async function GET(request: Request, context: RouteContext) {
  try {
    const user = await requireApiUser(request);
    const { workspaceId } = await context.params;
    await requireWorkspacePermission(user.id, workspaceId, "workspace.update");
    const workspace = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { organizationId: true },
    });
    if (!workspace) {
      return NextResponse.json({ error: { message: "Workspace not found" } }, { status: 404 });
    }
    const { effective, usage } = await platformPlansService.organizationEntitlements(
      workspace.organizationId,
      workspaceId,
    );
    return NextResponse.json({ effective, usage });
  } catch (error) {
    return apiError(error);
  }
}
