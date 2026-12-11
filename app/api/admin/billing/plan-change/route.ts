import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { planChangeQuoteSchema } from "@/lib/validations";
import { billingService } from "@/services/billing.service";

/**
 * Act on a plan change: upgrade → proration invoice (applies on
 * payment); downgrade → scheduled at period end.
 */
export async function POST(request: Request) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const input = planChangeQuoteSchema.parse(await parseJsonBody(request));
    const result = await billingService.createPlanChange(admin, input);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
