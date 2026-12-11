import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { planChangeQuoteSchema } from "@/lib/validations";
import { billingService } from "@/services/billing.service";

/** Proration quote for a plan change (no state changed). */
export async function POST(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const input = planChangeQuoteSchema.parse(await parseJsonBody(request));
    const quote = await billingService.quotePlanChange(
      input.subscriptionId,
      input.planId,
      input.billingInterval,
    );
    return NextResponse.json({ quote });
  } catch (error) {
    return apiError(error);
  }
}
