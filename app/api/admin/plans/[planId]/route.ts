import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { updatePlanSchema } from "@/lib/validations";
import { platformPlansService } from "@/services/platform-plans.service";

/** Edit a DRAFT plan (published plans are immutable — service enforces). */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ planId: string }> },
) {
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
