"use client";

import { inferAdditionalFields } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

import type { auth } from "@/lib/auth";

/**
 * Better Auth browser client. baseURL defaults to the current origin,
 * which is what we want — the handler is mounted at /api/auth.
 *
 * inferAdditionalFields types the server-side additional user fields
 * (currently isPlatformAdmin, Phase A) on the client session. The
 * `auth` import is type-only and erased at build time.
 */
export const authClient = createAuthClient({
  plugins: [inferAdditionalFields<typeof auth>()],
});

export const { signIn, signUp, signOut, useSession, sendVerificationEmail, requestPasswordReset } =
  authClient;
