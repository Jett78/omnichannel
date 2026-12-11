import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { platformPlansService } from "@/services/platform-plans.service";

/** Shadow usage report: every organization, plan, entitlements, usage. */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const rows = await platformPlansService.usageReport();
    return NextResponse.json({ rows });
  } catch (error) {
    return apiError(error);
  }
}
