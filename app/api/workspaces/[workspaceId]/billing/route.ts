import { NextResponse } from "next/server";

import { apiError, requireApiUser } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { requireWorkspacePermission } from "@/lib/workspace-auth";
import { billingService } from "@/services/billing.service";

interface RouteContext {
  params: Promise<{ workspaceId: string }>;
}

/**
 * GET /api/workspaces/[workspaceId]/billing — the organization's
 * invoices, pending upgrade request and available plans.
 * OWNER/ADMIN only (workspace.update): billing is not for agents.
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
    const billing = await billingService.customerBilling(workspace.organizationId);
    return NextResponse.json({ billing });
  } catch (error) {
    return apiError(error);
  }
}
