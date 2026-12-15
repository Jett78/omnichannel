import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { platformAnalyticsService } from "@/services/platform-analytics.service";

/**
 * Platform admin only (404 for everyone else). Everything the
 * superadmin Overview (/admin) renders: platform-wide counts, the
 * latest 10 audit entries, and platform analytics. Dates serialize
 * to ISO strings; the client formats them.
 */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const [counts, analytics] = await Promise.all([
      platformAnalyticsService.getOverviewCounts(),
      platformAnalyticsService.getPlatformAnalytics(),
    ]);
    return NextResponse.json({ ...counts, analytics });
  } catch (error) {
    return apiError(error);
  }
}
