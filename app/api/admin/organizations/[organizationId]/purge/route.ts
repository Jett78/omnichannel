import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { purgeOrganizationSchema } from "@/lib/validations";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/**
 * Permanently delete a soft-deleted organization (admin only, 404
 * for everyone else). Body: { password } — the acting admin's own
 * account password, verified server-side. Irreversible: the
 * organization, its workspaces and all data under them are removed.
 * Alive organization → 409 (soft-delete first).
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ organizationId: string }> },
) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { organizationId } = await params;
    const input = purgeOrganizationSchema.parse(await parseJsonBody(request));
    const organization = await platformProvisioningService.purgeOrganization(
      admin,
      organizationId,
      input,
      request.headers,
    );
    return NextResponse.json({ organization });
  } catch (error) {
    return apiError(error);
  }
}
