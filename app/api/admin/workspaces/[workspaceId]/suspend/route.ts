import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { suspendWorkspaceSchema } from "@/lib/validations";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/** Suspend a workspace (admin only, 404 otherwise). Reversible. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ workspaceId: string }> },
) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { workspaceId } = await params;
    const input = suspendWorkspaceSchema.parse(await parseJsonBody(request));
    const workspace = await platformProvisioningService.suspendWorkspace(
      admin,
      workspaceId,
      input,
    );
    return NextResponse.json({ workspace });
  } catch (error) {
    return apiError(error);
  }
}
