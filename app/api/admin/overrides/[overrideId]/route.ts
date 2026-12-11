import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { platformPlansService } from "@/services/platform-plans.service";

/** Remove an entitlement override. */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ overrideId: string }> },
) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { overrideId } = await params;
    const result = await platformPlansService.deleteOverride(admin, overrideId);
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error);
  }
}
