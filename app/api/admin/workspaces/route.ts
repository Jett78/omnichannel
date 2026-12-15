import { NextResponse } from "next/server";

import { parseAdminListParams, parseAdminSort } from "@/lib/admin-list";
import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/**
 * Platform admin only. One page of workspaces across organizations —
 * server-side search/sort/filter/pagination.
 * ?search=&sort=newest|oldest|name_asc|name_desc&status=ALL|ACTIVE|SUSPENDED
 * &organizationId=&page=1&pageSize=20
 */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const { search, page, pageSize, params } = parseAdminListParams(request);
    const result = await platformProvisioningService.listWorkspacesPage({
      search,
      sort: parseAdminSort(params.get("sort")),
      status: params.get("status") ?? undefined,
      organizationId: params.get("organizationId") ?? undefined,
      page,
      pageSize,
    });
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error);
  }
}
