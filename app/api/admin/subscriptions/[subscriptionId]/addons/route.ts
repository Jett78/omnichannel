import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { subscriptionAddonSchema } from "@/lib/validations";
import { platformPlansService } from "@/services/platform-plans.service";

/** Set an add-on quantity (extra seats/channels/AI); quantity 0 clears it. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ subscriptionId: string }> },
) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { subscriptionId } = await params;
    const input = subscriptionAddonSchema.parse(await parseJsonBody(request));
    const addon = await platformPlansService.setSubscriptionAddon(admin, subscriptionId, input);
    return NextResponse.json({ addon });
  } catch (error) {
    return apiError(error);
  }
}
