import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/** Resend the set-password email (Phase B; only before first password). */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ userId: string }> },
) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { userId } = await params;
    const user = await platformProvisioningService.resendSetPassword(admin, userId);
    return NextResponse.json({ user });
  } catch (error) {
    return apiError(error);
  }
}
