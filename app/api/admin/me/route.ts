import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";

/**
 * The signed-in platform admin, or 404 for everyone else (Phase A).
 * Proves the /api/admin/* guard: non-admins and signed-out requests
 * get the same 404 as a route that does not exist.
 */
export async function GET(request: Request) {
  try {
    const admin = await requirePlatformAdminApi(request);
    return NextResponse.json({
      id: admin.id,
      email: admin.email,
      name: admin.name,
      isPlatformAdmin: true,
    });
  } catch (error) {
    return apiError(error);
  }
}
