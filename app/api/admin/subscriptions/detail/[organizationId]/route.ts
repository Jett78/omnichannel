import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { AppError } from "@/lib/errors";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { platformPlansService } from "@/services/platform-plans.service";

/**
 * Platform admin only (404 for everyone else). Everything the
 * subscription detail page (/admin/subscriptions/[organizationId])
 * renders for one organization, plus the plan list for the price
 * lookup and the assign/change actions. 404 when the organization
 * (or its subscription row) does not exist. Dates serialize to ISO
 * strings; the client formats them.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ organizationId: string }> },
) {
  try {
    await requirePlatformAdminApi(request);
    const { organizationId } = await params;
    const [detail, plans] = await Promise.all([
      platformPlansService.subscriptionDetail(organizationId),
      platformPlansService.listPlans(),
    ]);
    if (!detail || !detail.row) throw AppError.notFound("Organization not found");
    return NextResponse.json({ detail, plans });
  } catch (error) {
    return apiError(error);
  }
}
