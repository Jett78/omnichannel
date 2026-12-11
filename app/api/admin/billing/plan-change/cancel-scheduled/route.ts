import { NextResponse } from "next/server";
import { z } from "zod";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { billingService } from "@/services/billing.service";

const bodySchema = z.object({ subscriptionId: z.string().min(1) });

export async function POST(request: Request) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { subscriptionId } = bodySchema.parse(await parseJsonBody(request));
    const result = await billingService.cancelScheduledPlanChange(admin, subscriptionId);
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error);
  }
}
