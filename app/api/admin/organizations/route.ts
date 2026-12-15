import { NextResponse } from "next/server";

import { parseAdminListParams } from "@/lib/admin-list";
import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { createOrganizationSchema } from "@/lib/validations";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

const STATUSES = [
  "ALL",
  "ACTIVE",
  "TRIALING",
  "PAST_DUE",
  "READ_ONLY",
  "SUSPENDED",
  "NO_PLAN",
  "DELETED",
] as const;

/**
 * Platform admin only (404 for everyone else). One page of
 * organizations — server-side search/status/plan filters and
 * pagination so thousands of customers never load at once.
 * ?search=&status=ALL|ACTIVE|…|NO_PLAN|DELETED&plan=ALL|<name>|NO_PLAN&page=1&pageSize=20
 */
export async function GET(request: Request) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { search, page, pageSize, params } = parseAdminListParams(request);
    const statusParam = params.get("status") ?? "ALL";
    const status = (STATUSES as readonly string[]).includes(statusParam)
      ? statusParam
      : "ALL";
    const result = await platformProvisioningService.listOrganizationsPage(
      { search, status, plan: params.get("plan") ?? "ALL", page, pageSize },
      admin.id,
    );
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const input = createOrganizationSchema.parse(await parseJsonBody(request));
    const organization = await platformProvisioningService.createOrganization(admin, input);
    return NextResponse.json({ organization }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
