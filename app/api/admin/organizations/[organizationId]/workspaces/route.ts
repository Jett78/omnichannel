import { NextResponse } from "next/server";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { createOrganizationWorkspaceSchema } from "@/lib/validations";
import { platformProvisioningService } from "@/services/platform-provisioning.service";

/** Create a workspace under an organization (Phase B, admin only). */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ organizationId: string }> },
) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { organizationId } = await params;
    const input = createOrganizationWorkspaceSchema.parse(await parseJsonBody(request));
    const workspace = await platformProvisioningService.createWorkspaceForOrganization(
      admin,
      organizationId,
      input,
    );
    return NextResponse.json({ workspace }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
