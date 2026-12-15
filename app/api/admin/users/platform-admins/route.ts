import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/**
 * Platform admin only (404 for everyone else). The platform admins
 * for the Users console's own section — a small list, loaded whole
 * (unlike regular users, which are server-paginated via
 * GET /api/admin/users). Rows carry createdAt as an ISO string;
 * the client formats the label.
 */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const items = await platformProvisioningService.listPlatformAdmins();
    return NextResponse.json({ items });
  } catch (error) {
    return apiError(error);
  }
}
