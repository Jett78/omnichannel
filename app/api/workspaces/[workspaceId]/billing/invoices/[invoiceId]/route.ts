import { NextResponse } from "next/server";

import { apiError, requireApiUser } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { requireWorkspacePermission } from "@/lib/workspace-auth";
import { billingService } from "@/services/billing.service";

interface RouteContext {
  params: Promise<{ workspaceId: string; invoiceId: string }>;
}

/**
 * One invoice for the workspace's organization. Another
 * organization's invoice id returns 404 (isolation).
 */
export async function GET(request: Request, context: RouteContext) {
  try {
    const user = await requireApiUser(request);
    const { workspaceId, invoiceId } = await context.params;
    await requireWorkspacePermission(user.id, workspaceId, "workspace.update");
    const workspace = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { organizationId: true },
    });
    if (!workspace) {
      return NextResponse.json({ error: { message: "Workspace not found" } }, { status: 404 });
    }
    const invoice = await billingService.getCustomerInvoice(
      workspace.organizationId,
      invoiceId,
    );
    return NextResponse.json({ invoice });
  } catch (error) {
    return apiError(error);
  }
}
