import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { assignSubscriptionSchema } from "@/lib/validations";
import { platformPlansService } from "@/services/platform-plans.service";

/** Platform admin only (404 for everyone else) — Phase C subscriptions. */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const rows = await platformPlansService.listSubscriptions();
    return NextResponse.json({ rows });
  } catch (error) {
    return apiError(error);
  }
}

/** Assign/change an organization's plan (previous subscription is cancelled, history kept). */
export async function POST(request: Request) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const input = assignSubscriptionSchema.parse(await parseJsonBody(request));
    const subscription = await platformPlansService.assignSubscription(admin, input);
    return NextResponse.json({ subscription }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
