import { NextResponse } from "next/server";

import { apiError, parseJsonBody, requireApiUser } from "@/lib/api";
import { notificationPreferencesUpdateSchema } from "@/lib/validations";
import { notificationService } from "@/services/notification.service";

/** The signed-in user's notification preferences (defaults applied). */
export async function GET(request: Request) {
  try {
    const user = await requireApiUser(request);
    const preferences = await notificationService.getPreferences(user.id);
    return NextResponse.json({ preferences });
  } catch (error) {
    return apiError(error);
  }
}

/** Update one or more of the signed-in user's notification preferences. */
export async function PATCH(request: Request) {
  try {
    const user = await requireApiUser(request);
    const patch = notificationPreferencesUpdateSchema.parse(await parseJsonBody(request));
    const preferences = await notificationService.updatePreferences(user.id, patch);
    return NextResponse.json({ preferences });
  } catch (error) {
    return apiError(error);
  }
}
