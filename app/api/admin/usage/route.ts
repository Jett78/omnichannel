import { NextResponse } from "next/server";

import { parseAdminListParams, parseAdminSort } from "@/lib/admin-list";
import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { platformPlansService } from "@/services/platform-plans.service";

/**
 * Platform admin only. One page of the usage report — organizations
 * paginated server-side, entitlements/usage computed (batched) for
 * the page only (bounded candidate set for health/usage sort).
 * ?search=&sort=newest|oldest|name_asc|name_desc|usage_desc
 * &plan=ALL|<plan name>|NO_PLAN&status=ALL|ACTIVE|PAST_DUE|READ_ONLY|SUSPENDED|NO_PLAN
 * &health=ALL|NEAR|OVER|NO_PLAN&page=1&pageSize=20
 */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const { search, page, pageSize, params } = parseAdminListParams(request);
    const result = await platformPlansService.usageReportPage({
      search,
      sort: parseAdminSort(params.get("sort")),
      plan: params.get("plan") ?? undefined,
      status: params.get("status") ?? undefined,
      health: params.get("health") ?? undefined,
      page,
      pageSize,
    });
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error);
  }
}
