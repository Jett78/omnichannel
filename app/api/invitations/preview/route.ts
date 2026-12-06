import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { workspaceService } from "@/services/workspace.service";

/**
 * Public invitation preview for the /accept-invite landing page — the
 * token is the credential, so no session is required. Lets a signed-out
 * invitee see which workspace invited them and create their account (or
 * sign in) right on the invite page.
 */
export async function GET(request: Request) {
  try {
    const token = new URL(request.url).searchParams.get("token")?.trim();
    if (!token) return NextResponse.json({ invitation: null });
    const invitation = await workspaceService.getInvitationPreview(token);
    return NextResponse.json({ invitation });
  } catch (error) {
    return apiError(error);
  }
}
