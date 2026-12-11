import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { createOrganizationSchema } from "@/lib/validations";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/** Platform admin only (404 for everyone else) — Phase B provisioning. */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const organizations = await platformProvisioningService.listOrganizations();
    return NextResponse.json({ organizations });
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const input = createOrganizationSchema.parse(await parseJsonBody(request));
    const organization = await platformProvisioningService.createOrganization(admin, input);
    return NextResponse.json({ organization }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
