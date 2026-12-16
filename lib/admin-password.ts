import { auth } from "@/lib/auth";
import { AppError } from "@/lib/errors";
import type { PlatformAdmin } from "@/lib/platform-admin";

/**
 * Wrong-password throttle for password-gated admin actions
 * (organization soft delete, permanent purge, platform-admin
 * grant/revoke, user delete, plan permanent delete share the
 * bucket). The routes verify the password through Better Auth's
 * server API, which bypasses Better Auth's HTTP rate limiter, so
 * attempts are capped here: 5 failures per admin per 15 minutes.
 * In-memory (per instance) — a speed bump against brute force with
 * a stolen session, not a distributed limiter; the session +
 * platform-admin flag are still required before a password can even
 * be tried.
 */
const ADMIN_PASSWORD_MAX_FAILURES = 5;
const ADMIN_PASSWORD_WINDOW_MS = 15 * 60 * 1000;
const adminPasswordFailures = new Map<string, number[]>();

function assertAdminPasswordAttemptsAllowed(adminId: string): void {
  const now = Date.now();
  const recent = (adminPasswordFailures.get(adminId) ?? []).filter(
    (at) => now - at < ADMIN_PASSWORD_WINDOW_MS,
  );
  adminPasswordFailures.set(adminId, recent);
  if (recent.length >= ADMIN_PASSWORD_MAX_FAILURES) {
    throw new AppError(
      "Too many incorrect password attempts. Wait 15 minutes and try again.",
      "TOO_MANY_ATTEMPTS",
      429,
    );
  }
}

function recordAdminPasswordFailure(adminId: string): void {
  const recent = adminPasswordFailures.get(adminId) ?? [];
  recent.push(Date.now());
  adminPasswordFailures.set(adminId, recent);
}

/**
 * Verify the acting admin's OWN account password for a sensitive
 * admin action, through Better Auth's server API against their
 * session — never a hand-rolled hash compare. Shared throttle
 * bucket: failures on any action count toward the same
 * 5-per-15-minutes cap. Wrong password throws 403
 * INVALID_PASSWORD with the caller's "nothing happened" message.
 */
export async function verifyAdminPassword(
  admin: PlatformAdmin,
  password: string,
  requestHeaders: Headers,
  failureMessage: string,
): Promise<void> {
  assertAdminPasswordAttemptsAllowed(admin.id);
  let passwordOk = false;
  try {
    const result = await auth.api.verifyPassword({
      body: { password },
      headers: requestHeaders,
    });
    passwordOk = result.status === true;
  } catch {
    // Better Auth throws INVALID_PASSWORD (also when the account has
    // no credential password at all) — same outward answer either way.
    passwordOk = false;
  }
  if (!passwordOk) {
    recordAdminPasswordFailure(admin.id);
    throw new AppError(failureMessage, "INVALID_PASSWORD", 403);
  }
  adminPasswordFailures.delete(admin.id);
}
