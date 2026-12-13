import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { deleteUserSchema } from "@/lib/validations";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/**
 * Hard-delete a user account. Password-gated (acting admin's own
 * password); guards (self / platform admin / sole workspace owner)
 * live in the service and return 409 with the reason.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ userId: string }> },
) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { userId } = await params;
    const input = deleteUserSchema.parse(await parseJsonBody(request));
    const result = await platformProvisioningService.deleteUser(
      admin,
      userId,
      input,
      request.headers,
    );
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error);
  }
}
