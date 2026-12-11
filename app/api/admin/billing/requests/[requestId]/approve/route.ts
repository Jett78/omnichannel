import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { reviewBillingRequestSchema } from "@/lib/validations";
import { billingService } from "@/services/billing.service";

interface RouteContext {
  params: Promise<{ requestId: string }>;
}

/** Approve an upgrade request — generates the activating invoice. */
export async function POST(request: Request, context: RouteContext) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { requestId } = await context.params;
    const raw = await parseJsonBody(request).catch(() => ({}));
    const { reviewNote } = reviewBillingRequestSchema.parse(raw ?? {});
    const result = await billingService.approveBillingRequest(admin, requestId, reviewNote);
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error);
  }
}
