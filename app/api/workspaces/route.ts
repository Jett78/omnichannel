import { NextResponse } from "next/server";

import { apiError, parseJsonBody, requireApiUser } from "@/lib/api";
import { AppError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";
import { createWorkspaceSchema } from "@/lib/validations";
import { workspaceService } from "@/services/workspace.service";

export async function GET(request: Request) {
  try {
    const user = await requireApiUser(request);
    const workspaces = await workspaceService.listWorkspacesForUser(user.id);
    return NextResponse.json({ workspaces });
  } catch (error) {
    return apiError(error);
  }
}

/**
 * Phase B: workspace creation is provisioning, not self-serve. Only a
 * platform admin may create one here (the /admin console uses
 * /api/admin/organizations/[id]/workspaces; this route remains for
 * admin tooling and creates a dedicated organization). Signed-in
 * non-admins get a clear 403 — this route's existence is no secret,
 * unlike /api/admin/* which 404s.
 */
export async function POST(request: Request) {
  try {
    const user = await requireApiUser(request);
    const dbUser = await prisma.user.findUnique({
      where: { id: user.id },
      select: { isPlatformAdmin: true },
    });
    if (!dbUser?.isPlatformAdmin) {
      throw AppError.forbidden(
        "Workspaces are created by Nepal Tech. Contact Nepal Tech to set up your workspace.",
      );
    }
    const input = createWorkspaceSchema.parse(await parseJsonBody(request));
    const workspace = await workspaceService.createWorkspace(user.id, input);
    return NextResponse.json({ workspace }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
