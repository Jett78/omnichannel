"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  clearVerificationWatch,
  createVerificationWatch,
  exchangeVerificationWatch,
  readVerificationWatch,
  registerVerificationWatch,
} from "@/features/auth/verification-watch-client";
import { authClient } from "@/lib/auth-client";
import { registerSchema } from "@/lib/validations";

type Mode = "create" | "signin" | "verify";

/**
 * Signed-out invite landing: create an account (or sign in) right on the
 * /accept-invite page, with the invited email locked in. After sign-up the
 * card switches to a waiting state — the verification email's link points
 * back at this page, and the verification watch signs this tab in the
 * moment the link is clicked on any device — so the invitee lands on the
 * Join button, never on a sign-in detour.
 */
export function InviteAuthForm({
  token,
  email,
  workspaceName,
}: {
  token: string;
  email: string;
  workspaceName: string;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("create");
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [justVerified, setJustVerified] = useState(false);
  const [watchId, setWatchId] = useState<string | null>(null);
  const [resendMessage, setResendMessage] = useState<string | null>(null);

  const invitePath = `/accept-invite?token=${encodeURIComponent(token)}`;

  // While waiting for verification, keep this browser's watch registered
  // so the exchange can sign this tab in when the click lands.
  useEffect(() => {
    if (mode !== "verify") return;
    const stored = readVerificationWatch(email);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setWatchId(stored);
    if (stored) void registerVerificationWatch(email, stored);
  }, [mode, email]);

  // Poll for the verification click (it often happens on another device).
  useEffect(() => {
    if (mode !== "verify" || justVerified) return;
    let cancelled = false;
    let attempts = 0;
    const timer = setInterval(() => {
      attempts += 1;
      if (attempts > 150) {
        clearInterval(timer);
        return;
      }
      void (async () => {
        try {
          const res = await fetch(
            `/api/auth/verification-status?email=${encodeURIComponent(email)}`,
            { cache: "no-store" },
          );
          if (!res.ok || cancelled) return;
          const data: unknown = await res.json();
          if (cancelled) return;
          if (data && typeof data === "object" && "verified" in data && data.verified === true) {
            clearInterval(timer);
            setJustVerified(true);
          }
        } catch {
          // A failed poll is not fatal — the next tick retries.
        }
      })();
    }, 4000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [mode, email, justVerified]);

  // Continue in its own effect (a timed navigation inside the polling
  // effect gets cancelled by that effect's cleanup — live QA, 2026-11-26):
  // exchange the watch for a session, then reload into the signed-in
  // Join view of this same page.
  useEffect(() => {
    if (!justVerified) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        if (watchId) {
          const exchanged = await exchangeVerificationWatch(email, watchId);
          if (cancelled) return;
          if (exchanged) {
            clearVerificationWatch();
            // Hard reload on purpose: the session cookie was just
            // created by the exchange, and this same page must
            // re-render in its signed-in (Join) state.
            // eslint-disable-next-line @next/next/no-location-assign-relative-destination
            window.location.assign(invitePath);
            return;
          }
        }
        if (!cancelled) router.refresh();
      })();
    }, 1200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [justVerified]);

  async function onCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setFieldErrors({});
    const formData = new FormData(event.currentTarget);
    const parsed = registerSchema.safeParse({
      name: formData.get("name"),
      email,
      password: formData.get("password"),
      confirmPassword: formData.get("confirmPassword"),
    });
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? "form");
        if (!errors[key]) errors[key] = issue.message;
      }
      setFieldErrors(errors);
      return;
    }
    setPending(true);
    try {
      const result = await authClient.signUp.email({
        name: parsed.data.name,
        email,
        password: parsed.data.password,
        callbackURL: invitePath,
      });
      if (result.error) {
        setError(result.error.message ?? "Could not create your account. Please try again.");
        return;
      }
      await createVerificationWatch(email);
      setMode("verify");
    } catch {
      setError("Something went wrong while creating your account. Please try again.");
    } finally {
      setPending(false);
    }
  }

  async function onSignIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const formData = new FormData(event.currentTarget);
    const password = String(formData.get("password") ?? "");
    setPending(true);
    try {
      const result = await authClient.signIn.email({ email, password });
      if (result.error) {
        const code = (result.error as { code?: string }).code;
        if (code === "EMAIL_NOT_VERIFIED" || result.error.status === 403) {
          await createVerificationWatch(email);
          setMode("verify");
          return;
        }
        setError(result.error.message ?? "Sign-in failed. Please try again.");
        return;
      }
      // Hard reload on purpose: re-render this page in its signed-in
      // (Join) state with the fresh session cookie.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign(invitePath);
    } catch {
      setError("Something went wrong while signing you in. Please try again.");
    } finally {
      setPending(false);
    }
  }

  async function onResend() {
    setPending(true);
    setResendMessage(null);
    try {
      const result = await authClient.sendVerificationEmail({ email, callbackURL: invitePath });
      setResendMessage(
        result.error
          ? (result.error.message ?? "Could not resend the verification email.")
          : "Verification email sent. Check your inbox (and spam folder).",
      );
    } catch {
      setResendMessage("Something went wrong. Please try again.");
    } finally {
      setPending(false);
    }
  }

  function fieldError(name: string) {
    return fieldErrors[name] ? (
      <p className="text-destructive text-xs">{fieldErrors[name]}</p>
    ) : null;
  }

  if (mode === "verify") {
    return (
      <div className="flex flex-col gap-4">
        <div className="rounded-lg border p-3">
          <p className="text-sm font-medium">Check your email to verify your account</p>
          <p className="text-muted-foreground mt-1 text-sm">
            We sent a verification link to <span className="text-foreground font-medium">{email}</span>.
            Click it and you&apos;ll come right back here to join{" "}
            <span className="text-foreground font-medium">{workspaceName}</span> — no sign-in needed.
            The link expires in 1 hour.
          </p>
        </div>
        {justVerified ? (
          <p className="text-center text-sm font-medium">Email verified — signing you in…</p>
        ) : (
          <p className="text-muted-foreground flex items-center justify-center gap-2 text-center text-sm">
            <span className="relative flex size-2">
              <span className="bg-primary absolute inline-flex h-full w-full animate-ping rounded-full opacity-60" />
              <span className="bg-primary relative inline-flex size-2 rounded-full" />
            </span>
            Waiting for the click — this page continues on its own.
          </p>
        )}
        <Button type="button" variant="outline" onClick={() => void onResend()} disabled={pending}>
          {pending ? "Sending…" : "Resend verification email"}
        </Button>
        {resendMessage ? <p className="text-center text-sm">{resendMessage}</p> : null}
        <p className="text-muted-foreground text-center text-xs">
          Already have an account?{" "}
          <button
            type="button"
            className="text-primary font-semibold underline-offset-4 hover:underline"
            onClick={() => setMode("signin")}
          >
            Sign in instead
          </button>
        </p>
      </div>
    );
  }

  if (mode === "signin") {
    return (
      <form onSubmit={(e) => void onSignIn(e)} className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor="invite-email">Email</Label>
          <Input id="invite-email" type="email" value={email} readOnly disabled />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="invite-password">Password</Label>
          <Input
            id="invite-password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
        </div>
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        ) : null}
        <Button type="submit" disabled={pending}>
          {pending ? "Signing in…" : `Sign in and join ${workspaceName}`}
        </Button>
        <p className="text-muted-foreground text-center text-xs">
          New here?{" "}
          <button
            type="button"
            className="text-primary font-semibold underline-offset-4 hover:underline"
            onClick={() => {
              setError(null);
              setMode("create");
            }}
          >
            Create your account
          </button>
        </p>
      </form>
    );
  }

  return (
    <form onSubmit={(e) => void onCreate(e)} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor="invite-name">Full name</Label>
        <Input id="invite-name" name="name" autoComplete="name" required />
        {fieldError("name")}
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="invite-email">Email</Label>
        <Input id="invite-email" type="email" value={email} readOnly disabled />
        <p className="text-muted-foreground text-xs">
          Your invitation was sent to this address, so your account must use it.
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="invite-password">Password</Label>
        <Input
          id="invite-password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
        />
        {fieldError("password") ?? (
          <p className="text-muted-foreground text-xs">At least 8 characters.</p>
        )}
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="invite-confirm">Confirm password</Label>
        <Input
          id="invite-confirm"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          required
        />
        {fieldError("confirmPassword")}
      </div>
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={pending}>
        {pending ? "Creating account…" : "Create account"}
      </Button>
      <p className="text-muted-foreground text-center text-xs">
        Already have an account?{" "}
        <button
          type="button"
          className="text-primary font-semibold underline-offset-4 hover:underline"
          onClick={() => {
            setError(null);
            setMode("signin");
          }}
        >
          Sign in
        </button>
      </p>
    </form>
  );
}
