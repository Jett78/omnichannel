import { NextResponse } from "next/server";

import { parseAdminListParams } from "@/lib/admin-list";
import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { platformPlansService } from "@/services/platform-plans.service";

/**
 * Platform admin only. One page of the usage report — organizations
 * paginated server-side, entitlements/usage computed (batched) for
 * the page only. ?search=&page=1&pageSize=20
 */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const { search, page, pageSize } = parseAdminListParams(request);
    const result = await platformPlansService.usageReportPage({ search, page, pageSize });
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error);
  }
}
