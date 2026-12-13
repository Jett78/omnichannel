import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { createAdminUserSchema } from "@/lib/validations";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

const ROLES = ["ALL", "OWNER", "ADMIN", "AGENT", "VIEWER"] as const;

/**
 * Platform admin only (404 for everyone else). One page of
 * non-platform-admin users — server-side search/role filter/
 * pagination so thousands of accounts never load at once.
 * ?search=&role=ALL|OWNER|ADMIN|AGENT|VIEWER&page=1&pageSize=20
 */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const params = new URL(request.url).searchParams;
    const roleParam = params.get("role") ?? "ALL";
    const role = (ROLES as readonly string[]).includes(roleParam)
      ? (roleParam as (typeof ROLES)[number])
      : "ALL";
    const result = await platformProvisioningService.listUsersPage({
      search: params.get("search") ?? undefined,
      role,
      page: Number(params.get("page") ?? 1),
      pageSize: Number(params.get("pageSize") ?? 20),
    });
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error);
  }
}

/** Create a customer account; a set-password email is sent. */
export async function POST(request: Request) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const input = createAdminUserSchema.parse(await parseJsonBody(request));
    const user = await platformProvisioningService.createUserByAdmin(admin, input);
    return NextResponse.json({ user }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
