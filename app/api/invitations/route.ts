import { NextResponse } from "next/server";

import { apiError, requireApiUser } from "@/lib/api";
import { workspaceService } from "@/services/workspace.service";

/** The signed-in user's own pending invitations (matched by their email). */
export async function GET(request: Request) {
  try {
    const user = await requireApiUser(request);
    const items = await workspaceService.listPendingInvitationsForUser(user.id);
    return NextResponse.json({ items });
  } catch (error) {
    return apiError(error);
  }
}
