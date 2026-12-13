import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { adminUpdateWorkspaceSchema } from "@/lib/validations";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/** Edit a workspace (name/slug/owner) from admin (404 otherwise). */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ workspaceId: string }> },
) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { workspaceId } = await params;
    const input = adminUpdateWorkspaceSchema.parse(await parseJsonBody(request));
    const workspace = await platformProvisioningService.updateWorkspace(
      admin,
      workspaceId,
      input,
    );
    return NextResponse.json({ workspace });
  } catch (error) {
    return apiError(error);
  }
}
