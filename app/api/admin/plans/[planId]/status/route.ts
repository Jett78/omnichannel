import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { planStatusSchema } from "@/lib/validations";
import { platformPlansService } from "@/services/platform-plans.service";

/** Publish or archive a plan. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ planId: string }> },
) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { planId } = await params;
    const input = planStatusSchema.parse(await parseJsonBody(request));
    const plan = await platformPlansService.setPlanStatus(admin, planId, input.status);
    return NextResponse.json({ plan });
  } catch (error) {
    return apiError(error);
  }
}
