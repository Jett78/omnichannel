import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { billingService } from "@/services/billing.service";

interface RouteContext {
  params: Promise<{ invoiceId: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { invoiceId } = await context.params;
    const invoice = await billingService.voidInvoice(admin, invoiceId);
    return NextResponse.json({ invoice });
  } catch (error) {
    return apiError(error);
  }
}
