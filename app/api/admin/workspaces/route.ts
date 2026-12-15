import { NextResponse } from "next/server";

import { parseAdminListParams } from "@/lib/admin-list";
import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/**
 * Platform admin only. One page of workspaces across organizations —
 * server-side search/pagination. ?search=&page=1&pageSize=20
 */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const { search, page, pageSize } = parseAdminListParams(request);
    const result = await platformProvisioningService.listWorkspacesPage({
      search,
      page,
      pageSize,
    });
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error);
  }
}
