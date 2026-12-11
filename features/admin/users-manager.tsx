"use client";

import { MailPlus, ShieldCheck, ShieldOff, UserPlus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface AdminUserRow {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  isPlatformAdmin: boolean;
  workspaceCount: number;
  hasPassword: boolean;
  createdLabel: string;
}

async function requestJson(
  url: string,
  method: string,
  body?: unknown,
): Promise<{ error: string | null; data: Record<string, unknown> | null }> {
  const res = await fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (res.ok) return { error: null, data };
  const message = (data?.error as { message?: string } | undefined)?.message;
  return { error: message ?? "Something went wrong. Please try again.", data };
}

/**
 * Users (Phase B): create a customer account (set-password email is
 * sent — no password ever passes through the superadmin), resend that
 * email until they set one, and grant/revoke platform admin.
 */
export function UsersManager({
  users,
  currentAdminId,
}: {
  users: AdminUserRow[];
  currentAdminId: string;
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [createNotice, setCreateNotice] = useState<string | null>(null);
  const [createPending, setCreatePending] = useState(false);
  const [rowPending, setRowPending] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [rowNotice, setRowNotice] = useState<string | null>(null);

  async function createUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreateError(null);
    setCreateNotice(null);
    setCreatePending(true);
    const { error, data } = await requestJson("/api/admin/users", "POST", { name, email });
    setCreatePending(false);
    if (error) {
      setCreateError(error);
      return;
    }
    const emailSent = (data?.user as { emailSent?: boolean } | undefined)?.emailSent;
    setCreateNotice(
      emailSent === false
        ? `Account created, but the set-password email could not be sent to ${email}. Use "Resend set-password" below.`
        : `Account created — a set-password email was sent to ${email}.`,
    );
    setName("");
    setEmail("");
    router.refresh();
  }

  async function rowAction(user: AdminUserRow, action: "grant" | "revoke" | "resend") {
    setRowError(null);
    setRowNotice(null);
    setRowPending(user.id);
    const { error } =
      action === "resend"
        ? await requestJson(`/api/admin/users/${user.id}/resend-set-password`, "POST")
        : await requestJson(`/api/admin/users/${user.id}/platform-admin`, "PATCH", {
            isPlatformAdmin: action === "grant",
          });
    setRowPending(null);
    if (error) {
      setRowError(error);
      return;
    }
    if (action === "resend") {
      setRowNotice(`Set-password email resent to ${user.email}.`);
    }
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="bg-card rounded-2xl border p-4 sm:p-5" aria-label="Create user">
        <h3 className="text-sm font-semibold">New user</h3>
        <p className="text-muted-foreground mt-0.5 text-xs">
          Creates the account and emails them a link to set their own password (valid 7 days).
        </p>
        <form onSubmit={(e) => void createUser(e)} className="mt-4 flex flex-wrap gap-3">
          <div className="min-w-48 flex-1">
            <Label htmlFor="user-name" className="sr-only">
              Full name
            </Label>
            <Input
              id="user-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Full name"
              required
              minLength={2}
              maxLength={100}
            />
          </div>
          <div className="min-w-56 flex-1">
            <Label htmlFor="user-email" className="sr-only">
              Email
            </Label>
            <Input
              id="user-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="customer@company.com"
              required
            />
          </div>
          <Button type="submit" disabled={createPending}>
            <UserPlus className="size-4" />
            {createPending ? "Creating…" : "Create user"}
          </Button>
        </form>
        {createError ? (
          <p className="text-destructive mt-3 text-sm" role="alert">
            {createError}
          </p>
        ) : null}
        {createNotice ? <p className="mt-3 text-sm text-emerald-600">{createNotice}</p> : null}
      </section>

      <section className="bg-card rounded-2xl border" aria-label="All users">
        <div className="border-b px-4 py-3 sm:px-5">
          <h3 className="text-sm font-semibold">All users ({users.length})</h3>
        </div>
        {rowError ? (
          <p className="text-destructive border-b px-4 py-3 text-sm sm:px-5" role="alert">
            {rowError}
          </p>
        ) : null}
        {rowNotice ? (
          <p className="border-b px-4 py-3 text-sm text-emerald-600 sm:px-5">{rowNotice}</p>
        ) : null}
        {users.length === 0 ? (
          <p className="text-muted-foreground px-4 py-10 text-center text-sm">No users yet.</p>
        ) : (
          <ul className="divide-y">
            {users.map((user) => (
              <li
                key={user.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:px-5"
              >
                <div className="min-w-0 flex-1 basis-56">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    <span className="truncate">{user.name}</span>
                    {user.isPlatformAdmin ? (
                      <Badge variant="default">
                        <ShieldCheck className="size-3" /> Platform admin
                      </Badge>
                    ) : null}
                    {!user.hasPassword ? <Badge variant="secondary">No password yet</Badge> : null}
                    {!user.emailVerified ? <Badge variant="outline">Unverified</Badge> : null}
                  </p>
                  <p className="text-muted-foreground truncate text-xs">
                    {user.email} · {user.workspaceCount} workspace
                    {user.workspaceCount === 1 ? "" : "s"} · since {user.createdLabel}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  {!user.hasPassword ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={rowPending === user.id}
                      onClick={() => void rowAction(user, "resend")}
                    >
                      <MailPlus className="size-4" />
                      Resend set-password
                    </Button>
                  ) : null}
                  {user.isPlatformAdmin ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={rowPending === user.id || user.id === currentAdminId}
                      title={
                        user.id === currentAdminId
                          ? "You cannot revoke your own platform admin access here"
                          : undefined
                      }
                      onClick={() => void rowAction(user, "revoke")}
                    >
                      <ShieldOff className="size-4" />
                      Revoke admin
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={rowPending === user.id}
                      onClick={() => void rowAction(user, "grant")}
                    >
                      <ShieldCheck className="size-4" />
                      Make platform admin
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
