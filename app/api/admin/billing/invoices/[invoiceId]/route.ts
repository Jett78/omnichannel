import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { billingService } from "@/services/billing.service";

interface RouteContext {
  params: Promise<{ invoiceId: string }>;
}

export async function GET(request: Request, context: RouteContext) {
  try {
    await requirePlatformAdminApi(request);
    const { invoiceId } = await context.params;
    const invoice = await billingService.getInvoice(invoiceId);
    return NextResponse.json({ invoice });
  } catch (error) {
    return apiError(error);
  }
}
