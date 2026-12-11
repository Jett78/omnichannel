import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { runLifecycleSweep } from "@/services/subscription-lifecycle.service";

/**
 * POST /api/admin/subscriptions/lifecycle/run — run the Phase D
 * lifecycle sweep now (the worker also runs it daily) and return
 * the transitions it made. Platform admin only.
 */
export async function POST(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const result = await runLifecycleSweep();
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error);
  }
}
