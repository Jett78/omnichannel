import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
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
 * - Password reset uses Better Auth's token flow; the reset URL is
 *   delivered through lib/mail.ts.
 */
const env = getEnv();

export const auth = betterAuth({
  appName: "Unified Omnichannel Inbox",
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.BETTER_AUTH_URL,
  trustedOrigins: [env.APP_URL, env.BETTER_AUTH_URL],
  database: prismaAdapter(getPrisma(), { provider: "postgresql" }),
  user: {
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
