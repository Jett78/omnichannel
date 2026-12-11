import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { billingService } from "@/services/billing.service";

interface RouteContext {
  params: Promise<{ paymentId: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { paymentId } = await context.params;
    const result = await billingService.refundPayment(admin, paymentId);
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error);
  }
}
