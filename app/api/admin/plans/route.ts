import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { createPlanSchema } from "@/lib/validations";
import { platformPlansService } from "@/services/platform-plans.service";

/** Platform admin only (404 for everyone else) — Phase C plans. */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const plans = await platformPlansService.listPlans();
    return NextResponse.json({ plans });
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const input = createPlanSchema.parse(await parseJsonBody(request));
    const plan = await platformPlansService.createPlan(admin, input);
    return NextResponse.json({ plan }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
