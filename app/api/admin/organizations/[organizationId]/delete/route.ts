import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { deleteOrganizationSchema } from "@/lib/validations";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/**
 * Soft-delete an organization (admin only, 404 for everyone else).
 * Body: { password } — the acting admin's own account password,
 * verified server-side. Data is kept; access is cut; restorable.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ organizationId: string }> },
) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { organizationId } = await params;
    const input = deleteOrganizationSchema.parse(await parseJsonBody(request));
    const organization = await platformProvisioningService.deleteOrganization(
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
