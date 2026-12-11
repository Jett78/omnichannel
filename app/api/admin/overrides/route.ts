import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { createEntitlementOverrideSchema } from "@/lib/validations";
import { platformPlansService } from "@/services/platform-plans.service";

/** Grant an entitlement override (reason required, audit-logged). */
export async function POST(request: Request) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const input = createEntitlementOverrideSchema.parse(await parseJsonBody(request));
    const override = await platformPlansService.createOverride(admin, input);
    return NextResponse.json({ override }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
