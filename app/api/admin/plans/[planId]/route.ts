import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { updatePlanSchema } from "@/lib/validations";
import { platformPlansService } from "@/services/platform-plans.service";

/**
 * Edit a plan in place (any status): entitlement changes apply to
 * current subscribers immediately, price changes from next invoice.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ planId: string }> }) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { planId } = await params;
    const input = updatePlanSchema.parse(await parseJsonBody(request));
    const plan = await platformPlansService.updatePlan(admin, planId, input);
    return NextResponse.json({ plan });
  } catch (error) {
    return apiError(error);
  }
}

/**
 * Delete a plan: hard-deletes only with zero history; otherwise the
 * service archives it and returns { deleted: false, archived: true }.
 */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ planId: string }> },
) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { planId } = await params;
    const result = await platformPlansService.deletePlan(admin, planId);
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error);
  }
}
