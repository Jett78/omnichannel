"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { InviteAuthForm } from "@/features/auth/invite-auth-form";
import { useSession } from "@/lib/auth-client";

type PendingInvitation = {
  id: string;
  role: string;
  token: string;
  expiresAt: string;
  workspace: { id: string; name: string };
  invitedBy: { name: string } | null;
};

type InvitationPreview = {
  valid: boolean;
  status: string;
  email: string;
  role: string;
  expiresAt: string;
  workspaceName: string;
  invitedByName: string | null;
};

function roleLabel(role: string): string {
  return role.charAt(0) + role.slice(1).toLowerCase();
}

function AcceptInviteInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: session, isPending } = useSession();
  const [token, setToken] = useState(searchParams.get("token") ?? "");
  const [preview, setPreview] = useState<InvitationPreview | null | undefined>(undefined);
  const [invitations, setInvitations] = useState<PendingInvitation[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Signed out with a token: load the public preview so the page can
  // show which workspace invited them and offer account creation (or
  // sign-in) right here, with the invited email locked in.
  useEffect(() => {
    if (session || !token) return;
    let cancelled = false;
    void fetch(`/api/invitations/preview?token=${encodeURIComponent(token)}`)
      .then((res) => (res.ok ? res.json() : { invitation: null }))
      .then((data: { invitation?: InvitationPreview | null }) => {
        if (!cancelled) setPreview(data.invitation ?? null);
      })
      .catch(() => {
        if (!cancelled) setPreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [session, token]);

  // Signed in without a token in the URL (e.g. routed here right after
  // sign-up): load the invitations addressed to this user's email so they
  // can join with one click instead of hunting for the email link.
  useEffect(() => {
    if (!session || token) return;
    let cancelled = false;
    void fetch("/api/invitations")
      .then((res) => (res.ok ? res.json() : { items: [] }))
      .then((data: { items?: PendingInvitation[] }) => {
        if (!cancelled) setInvitations(data.items ?? []);
      })
      .catch(() => {
        if (!cancelled) setInvitations([]);
      });
    return () => {
      cancelled = true;
    };
  }, [session, token]);

  async function acceptWithToken(tokenValue: string) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/invitations/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: tokenValue.trim() }),
      });
      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const msg =
          data && typeof data === "object" && "error" in data
            ? (data as { error: { message?: string } }).error.message
            : undefined;
        setMessage(msg ?? "Could not accept this invitation.");
        return;
      }
      const workspaceId =
        data && typeof data === "object" && "workspaceId" in data
          ? (data as { workspaceId: string }).workspaceId
          : null;
      if (workspaceId) {
        await fetch("/api/workspaces/active", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ workspaceId }),
        }).catch(() => null);
      }
      router.push("/dashboard");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  function onAccept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void acceptWithToken(token);
  }

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center gap-6 overflow-hidden bg-gradient-to-br from-indigo-100 via-slate-50 to-violet-100 p-6 dark:from-indigo-950 dark:via-neutral-950 dark:to-violet-950">
      <div
        aria-hidden
        className="absolute -top-24 -left-24 size-72 rounded-full bg-indigo-400/20 blur-3xl"
      />
      <div
        aria-hidden
        className="absolute -right-24 -bottom-24 size-72 rounded-full bg-violet-400/20 blur-3xl"
      />
      <div className="relative flex items-center gap-2">
        <span className="flex size-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-sm font-bold text-white shadow-md">
          U
        </span>
        <span className="text-lg font-semibold">Unified Inbox</span>
      </div>
      <Card className="relative w-full max-w-md">
        <CardHeader>
          <CardTitle>Accept invitation</CardTitle>
          <CardDescription>
            {isPending
              ? "Checking your session…"
              : session
                ? `Signed in as ${session.user.email}. The invitation must have been sent to this email address.`
                : preview?.valid
                  ? `${preview.invitedByName ?? "A teammate"} invited you to join ${preview.workspaceName}. Create your account below — or sign in if you already have one — and you'll land straight on the join button.`
                  : "Sign in (or create an account) with the email address the invitation was sent to — we'll bring you right back here to join."}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {session ? (
            <>
              {invitations && invitations.length > 0 ? (
                <div className="flex flex-col gap-3">
                  {invitations.map((invitation) => (
                    <div
                      key={invitation.id}
                      className="flex flex-col gap-2 rounded-lg border p-3"
                    >
                      <p className="text-sm">
                        You&apos;ve been invited to join{" "}
                        <span className="font-semibold">{invitation.workspace.name}</span> as{" "}
                        <span className="font-semibold">{roleLabel(invitation.role)}</span>
                        {invitation.invitedBy ? ` by ${invitation.invitedBy.name}` : ""}.
                      </p>
                      <p className="text-muted-foreground text-xs">
                        Expires{" "}
                        {new Date(invitation.expiresAt).toLocaleDateString("en-GB", {
                          day: "numeric",
                          month: "long",
                          year: "numeric",
                        })}
                      </p>
                      <Button
                        type="button"
                        disabled={busy}
                        onClick={() => void acceptWithToken(invitation.token)}
                      >
                        {busy ? "Joining…" : `Join ${invitation.workspace.name}`}
                      </Button>
                    </div>
                  ))}
                  {message ? (
                    <p className="text-destructive text-sm" role="alert">
                      {message}
                    </p>
                  ) : null}
                  <p className="text-muted-foreground text-center text-xs">
                    Or paste an invitation token below.
                  </p>
                </div>
              ) : null}
              <form onSubmit={onAccept} className="flex flex-col gap-4">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="token">Invitation token</Label>
                  <Input
                    id="token"
                    value={token}
                    onChange={(event) => setToken(event.target.value)}
                    placeholder="Paste the token from your invite link"
                    required={!invitations || invitations.length === 0}
                  />
                </div>
                {invitations && invitations.length > 0 ? null : message ? (
                  <p className="text-destructive text-sm" role="alert">
                    {message}
                  </p>
                ) : null}
                <Button type="submit" disabled={busy || !token.trim()}>
                  {busy ? "Joining…" : "Join workspace"}
                </Button>
              </form>
            </>
          ) : token && preview === undefined ? (
            <p className="text-muted-foreground text-sm">Loading your invitation…</p>
          ) : token && preview?.valid ? (
            <>
              <div className="rounded-lg border p-3">
                <p className="text-sm">
                  You&apos;ve been invited to join{" "}
                  <span className="font-semibold">{preview.workspaceName}</span> as{" "}
                  <span className="font-semibold">{roleLabel(preview.role)}</span>
                  {preview.invitedByName ? ` by ${preview.invitedByName}` : ""}.
                </p>
                <p className="text-muted-foreground mt-1 text-xs">
                  Expires{" "}
                  {new Date(preview.expiresAt).toLocaleDateString("en-GB", {
                    day: "numeric",
                    month: "long",
                    year: "numeric",
                  })}
                </p>
              </div>
              <InviteAuthForm
                token={token}
                email={preview.email}
                workspaceName={preview.workspaceName}
              />
            </>
          ) : (
            <div className="flex flex-col gap-3">
              {token && preview ? (
                <p className="text-destructive text-sm" role="alert">
                  This invitation is no longer valid — it may have expired or already been used.
                  Ask the workspace owner for a new invite.
                </p>
              ) : null}
              <div className="flex gap-2">
                <Button asChild className="flex-1">
                  <Link href={`/login?next=${encodeURIComponent(`/accept-invite?token=${token}`)}`}>
                    Sign in
                  </Link>
                </Button>
                <Button asChild variant="outline" className="flex-1">
                  <Link
                    href={`/register?next=${encodeURIComponent(`/accept-invite?token=${token}`)}`}
                  >
                    Create account
                  </Link>
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function AcceptInvitePage() {
  return (
    <Suspense>
      <AcceptInviteInner />
    </Suspense>
  );
}
"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useSession } from "@/lib/auth-client";

function AcceptInviteInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: session, isPending } = useSession();
  const [token, setToken] = useState(searchParams.get("token") ?? "");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onAccept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/invitations/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: token.trim() }),
      });
      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const msg =
          data && typeof data === "object" && "error" in data
            ? (data as { error: { message?: string } }).error.message
            : undefined;
        setMessage(msg ?? "Could not accept this invitation.");
        return;
      }
      const workspaceId =
        data && typeof data === "object" && "workspaceId" in data
          ? (data as { workspaceId: string }).workspaceId
          : null;
      if (workspaceId) {
        await fetch("/api/workspaces/active", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ workspaceId }),
        }).catch(() => null);
      }
      router.push("/dashboard");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center gap-6 overflow-hidden bg-gradient-to-br from-indigo-100 via-slate-50 to-violet-100 p-6 dark:from-indigo-950 dark:via-neutral-950 dark:to-violet-950">
      <div
        aria-hidden
        className="absolute -top-24 -left-24 size-72 rounded-full bg-indigo-400/20 blur-3xl"
      />
      <div
        aria-hidden
        className="absolute -right-24 -bottom-24 size-72 rounded-full bg-violet-400/20 blur-3xl"
      />
      <div className="relative flex items-center gap-2">
        <span className="flex size-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-sm font-bold text-white shadow-md">
          U
        </span>
        <span className="text-lg font-semibold">Unified Inbox</span>
      </div>
      <Card className="relative w-full max-w-md">
        <CardHeader>
          <CardTitle>Accept invitation</CardTitle>
          <CardDescription>
            {isPending
              ? "Checking your session…"
              : session
                ? `Signed in as ${session.user.email}. The invitation must have been sent to this email address.`
                : "Sign in (or create an account) with the email address the invitation was sent to — we'll bring you right back here to join."}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {session ? (
            <form onSubmit={(e) => void onAccept(e)} className="flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <Label htmlFor="token">Invitation token</Label>
                <Input
                  id="token"
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                  placeholder="Paste the token from your invite link"
                  required
                />
              </div>
              {message ? (
                <p className="text-destructive text-sm" role="alert">
                  {message}
                </p>
              ) : null}
              <Button type="submit" disabled={busy || !token.trim()}>
                {busy ? "Joining…" : "Join workspace"}
              </Button>
            </form>
          ) : (
            <div className="flex gap-2">
              <Button asChild className="flex-1">
                <Link href={`/login?next=${encodeURIComponent(`/accept-invite?token=${token}`)}`}>
                  Sign in
                </Link>
              </Button>
              <Button asChild variant="outline" className="flex-1">
                <Link
                  href={`/register?next=${encodeURIComponent(`/accept-invite?token=${token}`)}`}
                >
                  Create account
                </Link>
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function AcceptInvitePage() {
  return (
    <Suspense>
      <AcceptInviteInner />
    </Suspense>
  );
}
