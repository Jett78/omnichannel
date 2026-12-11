import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { billingService } from "@/services/billing.service";

export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const url = new URL(request.url);
    const requests = await billingService.listBillingRequests({
      status: url.searchParams.get("status") ?? undefined,
    });
    return NextResponse.json({ requests });
  } catch (error) {
    return apiError(error);
  }
}
