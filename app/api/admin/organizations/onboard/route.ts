import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { onboardCustomerSchema } from "@/lib/validations";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/**
 * One-form onboarding (platform admin only, 404 for everyone else):
 * organization + owner account + workspace in a single call. An
 * existing account with the owner email is reused as owner.
 */
export async function POST(request: Request) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const input = onboardCustomerSchema.parse(await parseJsonBody(request));
    const result = await platformProvisioningService.onboardCustomer(admin, input);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
