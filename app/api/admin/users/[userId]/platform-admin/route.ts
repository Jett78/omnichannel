import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { setPlatformAdminSchema } from "@/lib/validations";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/**
 * Grant/revoke platform admin (Phase B; password-confirmed,
 * last-admin guard in service).
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ userId: string }> },
) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { userId } = await params;
    const input = setPlatformAdminSchema.parse(await parseJsonBody(request));
    const user = await platformProvisioningService.setPlatformAdmin(
      admin,
      userId,
      input.isPlatformAdmin,
      input.password,
      request.headers,
    );
    return NextResponse.json({ user });
  } catch (error) {
    return apiError(error);
  }
}
