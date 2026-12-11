import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { recordPaymentSchema } from "@/lib/validations";
import { billingService } from "@/services/billing.service";

interface RouteContext {
  params: Promise<{ invoiceId: string }>;
}

/** Record a manual payment against this invoice. */
export async function POST(request: Request, context: RouteContext) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { invoiceId } = await context.params;
    const input = recordPaymentSchema.parse(await parseJsonBody(request));
    const result = await billingService.recordPayment(admin, { ...input, invoiceId });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
