import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";

import { getPlatformAdminFromHeaders } from "@/lib/platform-admin-check";

/**
 * Next 16 proxy (formerly middleware).
 *
 * Customer routes: OPTIMISTIC protection only — presence of a Better
 * Auth session cookie, not its validity. The real gate is the
 * server-side session check in app/(dashboard)/layout.tsx and in
 * every API route.
 *
 * /admin (Phase A) is the exception: it gets a REAL check here
 * (session + fresh isPlatformAdmin DB read). With Cache Components
 * the page streams behind a 200 shell, so a layout/page guard alone
 * cannot produce a 404 status — and customers must not learn /admin
 * exists. Non-admins are rewritten to the not-found route before
 * streaming starts. The rewrite carries an explicit 404 status
 * (Phase C): without it, Vercel served the not-found body with a
 * 200 status (soft-404) even though local builds returned 404.
 * The layout/page guards (lib/platform-admin.ts) stay as defense in
 * depth. Matcher is scoped so this DB check runs only for /admin.
 */
const PROTECTED_PREFIXES = [
  "/dashboard",
  "/inbox",
  "/contacts",
  "/channels",
  "/automation",
  "/team",
  "/analytics",
  "/settings",
  "/onboarding",
];
const AUTH_PREFIXES = ["/login", "/register"];

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const sessionCookie = getSessionCookie(request);

  if (pathname === "/admin" || pathname.startsWith("/admin/")) {
    const admin = sessionCookie ? await getPlatformAdminFromHeaders(request.headers) : null;
    if (!admin) {
      return NextResponse.rewrite(new URL("/_not-found", request.url), { status: 404 });
    }
    return NextResponse.next();
  }

  const isProtected = PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
  if (isProtected && !sessionCookie) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", pathname);
    return NextResponse.redirect(loginUrl);
  }

  const isAuthPage = AUTH_PREFIXES.some((prefix) => pathname === prefix);
  // Explicit auth intent wins over the signed-in shortcut: after a
  // set-password/reset link the browser may still hold ANOTHER
  // account's session (shared machine, earlier test account), and
  // bouncing /login?reset=1 to /dashboard strands the person who
  // just set their password in that old account — zero workspaces →
  // "your workspace is being set up" even though their workspace
  // exists. Same for verification and invitation (next) arrivals.
  const hasAuthIntent =
    request.nextUrl.searchParams.has("reset") ||
    request.nextUrl.searchParams.has("verified") ||
    request.nextUrl.searchParams.has("next") ||
    request.nextUrl.searchParams.has("email");
  if (isAuthPage && sessionCookie && !hasAuthIntent) {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/admin/:path*",
    "/dashboard/:path*",
    "/inbox/:path*",
    "/contacts/:path*",
    "/channels/:path*",
    "/automation/:path*",
    "/team/:path*",
    "/analytics/:path*",
    "/settings/:path*",
    "/onboarding/:path*",
    "/login",
    "/register",
  ],
};
