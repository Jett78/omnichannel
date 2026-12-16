import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { permanentDeletePlanSchema } from "@/lib/validations";
import { platformPlansService } from "@/services/platform-plans.service";

/**
 * Permanently delete a plan (admin only, 404 for everyone else).
 * Body: { password } — the acting admin's own account password,
 * verified server-side. Irreversible: the plan and every
 * subscription referencing it are removed; affected organizations
 * become no-plan. Normal DELETE archives instead when history
 * exists.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ planId: string }> },
) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { planId } = await params;
    const input = permanentDeletePlanSchema.parse(await parseJsonBody(request));
    const result = await platformPlansService.deletePlanPermanently(
      admin,
      planId,
      input,
      request.headers,
    );
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error);
  }
}
