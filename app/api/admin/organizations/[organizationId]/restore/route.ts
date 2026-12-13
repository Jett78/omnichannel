import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/** Restore a soft-deleted organization (admin only, 404 otherwise). */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ organizationId: string }> },
) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { organizationId } = await params;
    const organization = await platformProvisioningService.restoreOrganization(
      admin,
      organizationId,
    );
    return NextResponse.json({ organization });
  } catch (error) {
    return apiError(error);
  }
}
