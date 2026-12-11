import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { updateSubscriptionSchema } from "@/lib/validations";
import { platformPlansService } from "@/services/platform-plans.service";

/** Update subscription status / enforcement mode / period dates. */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ subscriptionId: string }> },
) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { subscriptionId } = await params;
    const input = updateSubscriptionSchema.parse(await parseJsonBody(request));
    const subscription = await platformPlansService.updateSubscription(
      admin,
      subscriptionId,
      input,
    );
    return NextResponse.json({ subscription });
  } catch (error) {
    return apiError(error);
  }
}
