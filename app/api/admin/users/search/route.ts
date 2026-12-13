import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/**
 * Owner-picker search (platform admin only): at most 10 users by
 * name/email plus the full match total. ?q=&limit=10
 */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const params = new URL(request.url).searchParams;
    const result = await platformProvisioningService.searchUsers({
      q: params.get("q") ?? undefined,
      limit: Number(params.get("limit") ?? 10),
    });
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error);
  }
}
