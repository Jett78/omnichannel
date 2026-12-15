import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { prisma } from "@/lib/prisma";

/**
 * Platform admin only (404 for everyone else). Latest 100 platform
 * audit entries for /admin/audit. Dates serialize to ISO strings;
 * the client formats them.
 */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const entries = await prisma.platformAuditLog.findMany({
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    return NextResponse.json({ entries });
  } catch (error) {
    return apiError(error);
  }
}
