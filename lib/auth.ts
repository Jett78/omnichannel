import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { headers } from "next/headers";

import { AppError } from "@/lib/errors";
import { getEnv } from "@/lib/env";
import { sendResetPasswordEmail, sendVerificationEmail } from "@/lib/mail";
import { getPrisma } from "@/lib/prisma";
import { verificationWatch } from "@/lib/verification-watch";

/**
 * Better Auth server instance (Phase 2).
 *
 * - Database sessions via the Prisma adapter (PostgreSQL).
 * - Email + password auth. Email verification is REQUIRED: sign-up
 *   emails a verification link and the account cannot sign in until
 *   the address is verified (accounts created before this was
 *   enforced were verified directly in the database).
 * - Self-serve sign-up is closed (Phase B, validateUserInfo below):
 *   only invitees with a pending invitation can create an account;
 *   customers are provisioned by the platform superadmin.
 * - Password reset uses Better Auth's token flow; the reset URL is
 *   delivered through lib/mail.ts.
 */
const env = getEnv();

const SIGN_UP_CLOSED_MESSAGE =
  "Accounts are created by Nepal Tech. If you were invited to a workspace, open your invitation link; otherwise contact Nepal Tech to get started.";

/** Pending, unexpired workspace invitation for this email? (Phase B gate) */
async function hasPendingInvitation(email: string): Promise<boolean> {
  if (!email) return false;
  const invitation = await getPrisma().invitation.findFirst({
    where: {
      email: { equals: email.toLowerCase(), mode: "insensitive" },
      status: "PENDING",
      expiresAt: { gt: new Date() },
    },
    select: { id: true },
  });
  return invitation !== null;
}

export const auth = betterAuth({
  appName: "Unified Omnichannel Inbox",
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.BETTER_AUTH_URL,
  trustedOrigins: [env.APP_URL, env.BETTER_AUTH_URL],
  database: prismaAdapter(getPrisma(), { provider: "postgresql" }),
  user: {
    /**
     * Self-serve sign-up is CLOSED (Phase B). Accounts are created by
     * the platform superadmin (services/platform-provisioning.service.ts,
     * direct DB rows — never reaches this hook) or by accepting a
     * workspace invitation. This gate runs inside Better Auth's
     * createUser for every sign-up path: a pending, unexpired
     * invitation for the email lets the invitee create their account;
     * everyone else is rejected with a clear 403.
     *
     * (emailAndPassword.disableSignUp was rejected as the mechanism:
     * it blocks invitee sign-up too.)
     */
    validateUserInfo: async ({ user, source }) => {
      if (source.action !== "create-user") return;
      const email = typeof user.email === "string" ? user.email : "";
      if (await hasPendingInvitation(email)) return;
      return { error: "sign_up_closed", errorDescription: SIGN_UP_CLOSED_MESSAGE };
    },
    additionalFields: {
      // Platform superadmin flag (Phase A). input:false is critical:
      // sign-up / update-user payloads can never set it — it is only
      // granted via scripts/make-platform-admin.ts or another platform
      // admin. Returned on the session so the client can route admins
      // to /admin after sign-in; the /admin guard still re-reads the
      // flag from the database (lib/platform-admin.ts).
      isPlatformAdmin: {
        type: "boolean",
        required: false,
        defaultValue: false,
        input: false,
      },
    },
  },
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    minPasswordLength: 8,
    maxPasswordLength: 128,
    sendResetPassword: async ({ user, url }) => {
      await sendResetPasswordEmail(user.email, url);
    },
    onPasswordReset: async ({ user }) => {
      console.log(`[auth] Password reset completed for ${user.email}`);
      // Phase B: admin-created accounts start unverified and set
      // their first password through the emailed link — receiving
      // that link proves ownership of the address, so completing the
      // reset verifies it (otherwise requireEmailVerification would
      // block their first sign-in).
      if (!user.emailVerified) {
        await getPrisma().user.update({
          where: { id: user.id },
          data: { emailVerified: true },
        });
      }
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    // An unverified sign-in attempt emails a fresh verification
    // link, so users who lost the first one can recover themselves.
    sendOnSignIn: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => {
      await sendVerificationEmail(user.email, url);
    },
  },
  session: {
    expiresIn: 60 * 60 * 24 * 7, // 7 days
    updateAge: 60 * 60 * 24, // refresh session once per day
    cookieCache: { enabled: true, maxAge: 5 * 60 },
  },
  hooks: {
    /**
     * Phase B sign-up gate, endpoint level. validateUserInfo above is
     * the defense-in-depth check inside createUser, but Better Auth's
     * sign-up endpoint deliberately swallows its 403 into an
     * anti-enumeration fake-success (requireEmailVerification is on) —
     * the account is not created, yet the stranger is told nothing.
     * Sign-up closure is public policy here, not a secret, so reject
     * up front with a clear error instead. Invitees pass through.
     */
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== "/sign-up/email") return;
      const body = ctx.body as { email?: unknown } | undefined;
      const email = typeof body?.email === "string" ? body.email : "";
      // Same rejection whether or not the email already has an
      // account — the response must not leak which emails exist.
      if (await hasPendingInvitation(email)) return;
      throw new APIError("FORBIDDEN", {
        code: "sign_up_closed",
        message: SIGN_UP_CLOSED_MESSAGE,
      });
    }),
  },
  // Lets the tab that started a sign-up sign itself in once the
  // email is verified on any device (see the plugin for the design).
  plugins: [verificationWatch()],
});

export type AuthSession = typeof auth.$Infer.Session;

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  image: string | null;
}

/** Current signed-in user from the request session, or null. */
export async function getCurrentUser(): Promise<SessionUser | null> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) return null;
  return {
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
    emailVerified: session.user.emailVerified,
    image: session.user.image ?? null,
  };
}

/** Like getCurrentUser, but throws 401 when unauthenticated. */
export async function requireCurrentUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) throw AppError.unauthorized("You must be signed in");
  return user;
}

/** Full session (user + session record) for API route handlers. */
export async function getSession() {
  return auth.api.getSession({ headers: await headers() });
}
