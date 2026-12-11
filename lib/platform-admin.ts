import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { AppError } from "@/lib/errors";
import { getPlatformAdminFromHeaders, type PlatformAdmin } from "@/lib/platform-admin-check";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";

export type { PlatformAdmin };

/**
 * Platform superadmin guards (Phase A).
 *
 * The /admin console operates across ALL workspaces, so it is gated by
 * User.isPlatformAdmin — a platform-level flag, separate from the
 * workspace roles in lib/permissions.ts. The core check (session +
 * fresh DB flag read) lives in lib/platform-admin-check.ts and is
 * shared with Proxy, which decides the real 404 status before the
 * page streams; these guards are the in-app defense in depth so page
 * data can never render for a non-admin even if Proxy is bypassed.
 *
 * Non-admins get 404, never a redirect or 403 — customers must not
 * learn that /admin exists.
 */

/** Signed-in platform admin (fresh DB read), or null. */
export async function getPlatformAdmin(): Promise<PlatformAdmin | null> {
  return getPlatformAdminFromHeaders(await headers());
}

/**
 * Page guard for app/admin/*: returns the admin, or renders the 404
 * page for signed-out users and non-admins alike. Call it in the
 * layout AND at the top of every admin page before any data query —
 * with streaming, a layout-only guard does not stop the page from
 * rendering into the response payload.
 */
export async function requirePlatformAdminPage(): Promise<PlatformAdmin> {
  const admin = await getPlatformAdmin();
  if (!admin) notFound();
  return admin;
}

/**
 * API guard for /api/admin/*: returns the admin, or throws a 404
 * AppError (translated by apiError in lib/api.ts). Takes the request
 * so the session is read from its headers, like requireApiUser.
 */
export async function requirePlatformAdminApi(request: Request): Promise<PlatformAdmin> {
  const admin = await getPlatformAdminFromHeaders(request.headers);
  if (!admin) throw AppError.notFound("Not found");
  return admin;
}

/**
 * Record a superadmin action in PlatformAuditLog. actorEmail is
 * snapshotted so the entry stays readable if the account is deleted.
 */
export async function logPlatformAction(
  actor: PlatformAdmin,
  action: string,
  target?: { targetType?: string; targetId?: string; metadata?: Prisma.InputJsonValue },
): Promise<void> {
  await prisma.platformAuditLog.create({
    data: {
      actorId: actor.id,
      actorEmail: actor.email,
      action,
      targetType: target?.targetType ?? null,
      targetId: target?.targetId ?? null,
      metadata: target?.metadata ?? undefined,
    },
  });
}
