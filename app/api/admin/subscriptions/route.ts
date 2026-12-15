import { NextResponse } from "next/server";

import { parseAdminListParams } from "@/lib/admin-list";
import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { assignSubscriptionSchema } from "@/lib/validations";
import { platformPlansService } from "@/services/platform-plans.service";

const STATUSES = [
  "ALL",
  "TRIALING",
  "ACTIVE",
  "PAST_DUE",
  "READ_ONLY",
  "SUSPENDED",
  "NO_PLAN",
] as const;

/**
 * Platform admin only (404 for everyone else). One page of
 * subscription summaries — server-side search/status filter/
 * pagination; usage computed for the page only.
 * ?search=&status=ALL|TRIALING|…|NO_PLAN&page=1&pageSize=20
 */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const { search, page, pageSize, params } = parseAdminListParams(request);
    const statusParam = params.get("status") ?? "ALL";
    const status = (STATUSES as readonly string[]).includes(statusParam)
      ? statusParam
      : "ALL";
    const result = await platformPlansService.listSubscriptionSummariesPage({
      search,
      status,
      page,
      pageSize,
    });
    return NextResponse.json(result);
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
