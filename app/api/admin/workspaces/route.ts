import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/** All workspaces across organizations (Phase B, admin only). */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const workspaces = await platformProvisioningService.listWorkspaces();
    return NextResponse.json({ workspaces });
  } catch (error) {
    return apiError(error);
  }
}
