import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { createAdminUserSchema } from "@/lib/validations";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/** Platform admin only (404 for everyone else) — Phase B provisioning. */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const users = await platformProvisioningService.listUsers();
    return NextResponse.json({ users });
  } catch (error) {
    return apiError(error);
  }
}

/** Create a customer account; a set-password email is sent. */
export async function POST(request: Request) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const input = createAdminUserSchema.parse(await parseJsonBody(request));
    const user = await platformProvisioningService.createUserByAdmin(admin, input);
    return NextResponse.json({ user }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
