import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/** Resume a suspended workspace (admin only, 404 otherwise). */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ workspaceId: string }> },
) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { workspaceId } = await params;
    const workspace = await platformProvisioningService.resumeWorkspace(admin, workspaceId);
    return NextResponse.json({ workspace });
  } catch (error) {
    return apiError(error);
  }
}
