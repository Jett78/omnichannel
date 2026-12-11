import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { generateRenewalInvoiceSchema } from "@/lib/validations";
import { billingService } from "@/services/billing.service";

/** Generate a renewal invoice for a subscription's current plan. */
export async function POST(request: Request) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const input = generateRenewalInvoiceSchema.parse(await parseJsonBody(request));
    const invoice = await billingService.generateRenewalInvoice(admin, input);
    return NextResponse.json({ invoice }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
