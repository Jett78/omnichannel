import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

/**
 * Core platform-admin check (Phase A), shared by the page/API guards
 * (lib/platform-admin.ts) and Proxy (proxy.ts).
 *
 * This module deliberately imports nothing from next/navigation so
 * Proxy can use it: with Cache Components the /admin page streams
 * behind a 200 shell, so the real 404 for non-admins must be decided
 * in Proxy before streaming starts (Next docs: loading.md "Status
 * codes"). The layout/page guards remain as defense in depth.
 *
 * The flag is always re-read from the database — the session copy
 * (cookie cache, 5 min) can be stale after a grant/revoke, and a
 * revoked admin must lose access immediately.
 */
export interface PlatformAdmin {
  id: string;
  email: string;
  name: string;
}

/** Platform admin for these request headers (fresh DB read), or null. */
export async function getPlatformAdminFromHeaders(
  requestHeaders: Headers,
): Promise<PlatformAdmin | null> {
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session?.user) return null;
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, email: true, name: true, isPlatformAdmin: true },
  });
  if (!user?.isPlatformAdmin) return null;
  return { id: user.id, email: user.email, name: user.name };
}
