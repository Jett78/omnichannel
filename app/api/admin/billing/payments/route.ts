import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { recordPaymentSchema } from "@/lib/validations";
import { billingService } from "@/services/billing.service";

export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const url = new URL(request.url);
    const payments = await billingService.listPayments({
      organizationId: url.searchParams.get("organizationId") ?? undefined,
    });
    return NextResponse.json({ payments });
  } catch (error) {
    return apiError(error);
  }
}

/** Record a standalone manual payment (optionally extending a subscription). */
export async function POST(request: Request) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const input = recordPaymentSchema.parse(await parseJsonBody(request));
    const result = await billingService.recordPayment(admin, input);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
