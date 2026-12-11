import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { createInvoiceSchema } from "@/lib/validations";
import { billingService } from "@/services/billing.service";

/** Platform admin only (404 for everyone else) — Phase E billing. */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const url = new URL(request.url);
    const invoices = await billingService.listInvoices({
      organizationId: url.searchParams.get("organizationId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
    });
    return NextResponse.json({ invoices });
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const input = createInvoiceSchema.parse(await parseJsonBody(request));
    const invoice = await billingService.createInvoice(admin, input);
    return NextResponse.json({ invoice }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
