import { NextResponse } from "next/server";

import { apiError, parseJsonBody, requireApiUser } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { createUpgradeRequestSchema } from "@/lib/validations";
import { requireWorkspacePermission } from "@/lib/workspace-auth";
import { billingService } from "@/services/billing.service";

interface RouteContext {
  params: Promise<{ workspaceId: string }>;
}

/**
 * Request a plan upgrade. Nepal Tech reviews it and sends an
 * invoice — there is no self-serve checkout yet.
 */
export async function POST(request: Request, context: RouteContext) {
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
    const input = createUpgradeRequestSchema.parse(await parseJsonBody(request));
    const billingRequest = await billingService.createUpgradeRequest(
      { id: user.id, email: user.email },
      workspace.organizationId,
      input,
    );
    return NextResponse.json({ request: billingRequest }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
