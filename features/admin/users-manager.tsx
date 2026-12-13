"use client";

import {
  Eye,
  EyeOff,
  MailPlus,
  Search,
  ShieldCheck,
  ShieldOff,
  UserPlus,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";

import { PaginationBar } from "@/components/pagination-bar";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type WorkspaceRole = "OWNER" | "ADMIN" | "AGENT" | "VIEWER";

export interface AdminUserRow {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  isPlatformAdmin: boolean;
  workspaceCount: number;
  /** Distinct workspace roles held in ANY workspace, owner-first. */
  roles: WorkspaceRole[];
  hasPassword: boolean;
  createdLabel: string;
}

const PAGE_SIZE = 20;

const ROLE_FILTERS: { value: WorkspaceRole | "ALL"; label: string }[] = [
  { value: "ALL", label: "All" },
  { value: "OWNER", label: "Owner" },
  { value: "ADMIN", label: "Admin" },
  { value: "AGENT", label: "Agent" },
  { value: "VIEWER", label: "Viewer" },
];

const ROLE_LABEL: Record<WorkspaceRole, string> = {
  OWNER: "Owner",
  ADMIN: "Admin",
  AGENT: "Agent",
  VIEWER: "Viewer",
};

const ROLE_BADGE_VARIANT: Record<
  WorkspaceRole,
  "info" | "secondary" | "muted" | "outline"
> = {
  OWNER: "info",
  ADMIN: "secondary",
  AGENT: "muted",
  VIEWER: "outline",
};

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

function RoleBadges({ roles }: { roles: WorkspaceRole[] }) {
  if (roles.length === 0) {
    return <span className="text-muted-foreground text-xs">No workspace</span>;
  }
  return (
    <span className="flex flex-wrap gap-1">
      {roles.map((role) => (
        <Badge key={role} variant={ROLE_BADGE_VARIANT[role]}>
          {ROLE_LABEL[role]}
        </Badge>
      ))}
    </span>
  );
}

function UserCell({ user }: { user: AdminUserRow }) {
  return (
    <div className="min-w-0">
      <p className="flex flex-wrap items-center gap-2 font-medium">
        <span className="truncate">{user.name}</span>
        {!user.hasPassword ? <Badge variant="secondary">No password yet</Badge> : null}
        {!user.emailVerified ? <Badge variant="outline">Unverified</Badge> : null}
      </p>
      <p className="text-muted-foreground truncate text-xs">{user.email}</p>
    </div>
  );
}

/**
 * Users (Phase B): create a customer account (set-password email is
 * sent — no password ever passes through the superadmin), resend that
 * email until they set one, and grant/revoke platform admin.
 *
 * Layout: New user form, then Platform admins (their own section —
 * they never appear in All users), then All users as a table with
 * workspace-role filter chips, search, and 20-per-page pagination.
 * Filtering/pagination are client-side over the loaded list (admin
 * scale). Granting or revoking platform admin requires the acting
 * superadmin's own password, verified server-side.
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

  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<WorkspaceRole | "ALL">("ALL");
  const [page, setPage] = useState(1);

  const [adminTarget, setAdminTarget] = useState<{
    user: AdminUserRow;
    action: "grant" | "revoke";
  } | null>(null);
  const [adminPassword, setAdminPassword] = useState("");
  const [showAdminPassword, setShowAdminPassword] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [adminPending, setAdminPending] = useState(false);

  const platformAdmins = useMemo(
    () => users.filter((user) => user.isPlatformAdmin),
    [users],
  );
  const regularUsers = useMemo(
    () => users.filter((user) => !user.isPlatformAdmin),
    [users],
  );

  const filtersActive = search.trim() !== "" || roleFilter !== "ALL";
  const filteredUsers = useMemo(() => {
    const query = search.trim().toLowerCase();
    return regularUsers.filter((user) => {
      if (roleFilter !== "ALL" && !user.roles.includes(roleFilter)) return false;
      if (
        query &&
        !user.name.toLowerCase().includes(query) &&
        !user.email.toLowerCase().includes(query)
      ) {
        return false;
      }
      return true;
    });
  }, [regularUsers, search, roleFilter]);

  const pageCount = Math.max(1, Math.ceil(filteredUsers.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const pageUsers = filteredUsers.slice(
    (safePage - 1) * PAGE_SIZE,
    safePage * PAGE_SIZE,
  );

  function clearFilters() {
    setSearch("");
    setRoleFilter("ALL");
    setPage(1);
  }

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
    clearFilters();
    router.refresh();
  }

  async function resendSetPassword(user: AdminUserRow) {
    setRowError(null);
    setRowNotice(null);
    setRowPending(user.id);
    const { error } = await requestJson(
      `/api/admin/users/${user.id}/resend-set-password`,
      "POST",
    );
    setRowPending(null);
    if (error) {
      setRowError(error);
      return;
    }
    setRowNotice(`Set-password email resent to ${user.email}.`);
    router.refresh();
  }

  function openAdminDialog(user: AdminUserRow, action: "grant" | "revoke") {
    setAdminTarget({ user, action });
    setAdminPassword("");
    setShowAdminPassword(false);
    setAdminError(null);
  }

  async function submitAdminChange() {
    if (!adminTarget || !adminPassword) return;
    setAdminError(null);
    setAdminPending(true);
    const { error } = await requestJson(
      `/api/admin/users/${adminTarget.user.id}/platform-admin`,
      "PATCH",
      { isPlatformAdmin: adminTarget.action === "grant", password: adminPassword },
    );
    setAdminPending(false);
    if (error) {
      setAdminError(error);
      return;
    }
    setRowError(null);
    setRowNotice(
      adminTarget.action === "grant"
        ? `${adminTarget.user.name} is now a platform admin.`
        : `Platform admin revoked for ${adminTarget.user.name}.`,
    );
    setAdminTarget(null);
    setAdminPassword("");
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

      {rowError ? (
        <p className="text-destructive text-sm" role="alert">
          {rowError}
        </p>
      ) : null}
      {rowNotice ? <p className="text-sm text-emerald-600">{rowNotice}</p> : null}

      <section className="bg-card rounded-2xl border" aria-label="Platform admins">
        <div className="border-b px-4 py-3 sm:px-5">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <ShieldCheck className="size-4 text-indigo-600 dark:text-indigo-300" />
            Platform admins ({platformAdmins.length})
          </h3>
          <p className="text-muted-foreground mt-0.5 text-xs">
            Full access to every customer, subscription, and invoice in this console.
          </p>
        </div>
        {platformAdmins.length === 0 ? (
          <p className="text-muted-foreground px-4 py-10 text-center text-sm">
            No platform admins.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="bg-muted/30 text-muted-foreground border-b text-left text-xs">
                  <th className="px-4 py-2.5 font-medium sm:px-5">User</th>
                  <th className="px-3 py-2.5 font-medium">Roles</th>
                  <th className="px-3 py-2.5 font-medium">Workspaces</th>
                  <th className="px-3 py-2.5 font-medium">Since</th>
                  <th className="px-3 py-2.5 font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {platformAdmins.map((user) => (
                  <tr key={user.id} className="hover:bg-muted/30">
                    <td className="px-4 py-3 sm:px-5">
                      <UserCell user={user} />
                    </td>
                    <td className="px-3 py-3">
                      <RoleBadges roles={user.roles} />
                    </td>
                    <td className="px-3 py-3 tabular-nums">{user.workspaceCount}</td>
                    <td className="text-muted-foreground px-3 py-3 whitespace-nowrap">
                      {user.createdLabel}
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={user.id === currentAdminId}
                          title={
                            user.id === currentAdminId
                              ? "You cannot revoke your own platform admin access here"
                              : undefined
                          }
                          onClick={() => openAdminDialog(user, "revoke")}
                        >
                          <ShieldOff className="size-4" />
                          Revoke admin
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="bg-card rounded-2xl border" aria-label="All users">
        <div className="flex flex-col gap-3 border-b px-4 py-3 sm:px-5">
          <h3 className="text-sm font-semibold">All users ({regularUsers.length})</h3>
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-56 flex-1 sm:max-w-xs">
              <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
              <Label htmlFor="users-search" className="sr-only">
                Search users
              </Label>
              <Input
                id="users-search"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search name or email…"
                className="pl-8"
              />
            </div>
            {filtersActive ? (
              <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
                <X className="size-4" />
                Clear filters
              </Button>
            ) : null}
          </div>
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label="Filter by workspace role"
          >
            {ROLE_FILTERS.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                onClick={() => {
                  setRoleFilter(value);
                  setPage(1);
                }}
                className={
                  roleFilter === value
                    ? "bg-indigo-600 rounded-full px-3 py-1 text-xs font-medium text-white"
                    : "bg-card text-muted-foreground hover:text-foreground rounded-full border px-3 py-1 text-xs font-medium"
                }
              >
                {label}
              </button>
            ))}
            <span className="text-muted-foreground ml-auto text-xs tabular-nums">
              {filteredUsers.length} of {regularUsers.length} user
              {regularUsers.length === 1 ? "" : "s"}
            </span>
          </div>
        </div>

        {regularUsers.length === 0 ? (
          <p className="text-muted-foreground px-4 py-10 text-center text-sm">No users yet.</p>
        ) : filteredUsers.length === 0 ? (
          <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
            <p className="text-muted-foreground text-sm">
              No users match this search and filters.
            </p>
            <Button type="button" variant="outline" size="sm" onClick={clearFilters}>
              Clear filters
            </Button>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-sm">
                <thead>
                  <tr className="bg-muted/30 text-muted-foreground border-b text-left text-xs">
                    <th className="px-4 py-2.5 font-medium sm:px-5">User</th>
                    <th className="px-3 py-2.5 font-medium">Roles</th>
                    <th className="px-3 py-2.5 font-medium">Workspaces</th>
                    <th className="px-3 py-2.5 font-medium">Since</th>
                    <th className="px-3 py-2.5 font-medium">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {pageUsers.map((user) => (
                    <tr key={user.id} className="hover:bg-muted/30">
                      <td className="px-4 py-3 sm:px-5">
                        <UserCell user={user} />
                      </td>
                      <td className="px-3 py-3">
                        <RoleBadges roles={user.roles} />
                      </td>
                      <td className="px-3 py-3 tabular-nums">{user.workspaceCount}</td>
                      <td className="text-muted-foreground px-3 py-3 whitespace-nowrap">
                        {user.createdLabel}
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex flex-wrap justify-end gap-2">
                          {!user.hasPassword ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={rowPending === user.id}
                              onClick={() => void resendSetPassword(user)}
                            >
                              <MailPlus className="size-4" />
                              Resend set-password
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => openAdminDialog(user, "grant")}
                          >
                            <ShieldCheck className="size-4" />
                            Make platform admin
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="border-t px-4 py-3 sm:px-5">
              <PaginationBar
                page={safePage}
                pageCount={pageCount}
                onPageChange={setPage}
                summary={
                  <>
                    Showing {(safePage - 1) * PAGE_SIZE + 1}–
                    {Math.min(safePage * PAGE_SIZE, filteredUsers.length)} of{" "}
                    {filteredUsers.length} user{filteredUsers.length === 1 ? "" : "s"}
                  </>
                }
              />
            </div>
          </>
        )}
      </section>

      <AlertDialog
        open={adminTarget !== null}
        onOpenChange={(open) => {
          if (!open && !adminPending) {
            setAdminTarget(null);
            setAdminPassword("");
            setAdminError(null);
            setShowAdminPassword(false);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {adminTarget?.action === "grant"
                ? `Make ${adminTarget.user.name} a platform admin?`
                : `Revoke platform admin from ${adminTarget?.user.name}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {adminTarget?.action === "grant" ? (
                <>
                  {adminTarget.user.name} ({adminTarget.user.email}) will get full access to
                  this admin console — every customer organization, workspace, subscription,
                  and invoice, including billing and deletion actions. Only grant this to
                  someone you fully trust.
                </>
              ) : (
                <>
                  {adminTarget?.user.name} ({adminTarget?.user.email}) will immediately lose
                  access to this admin console and every customer in it. Their own workspace
                  access is unaffected. You can grant it again later.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitAdminChange();
            }}
            className="flex flex-col gap-3"
          >
            <div>
              <Label htmlFor="platform-admin-password">Your password</Label>
              <div className="relative mt-1.5">
                <Input
                  id="platform-admin-password"
                  type={showAdminPassword ? "text" : "password"}
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  placeholder="Enter your account password to confirm"
                  autoComplete="current-password"
                  className="pr-10"
                />
                <button
                  type="button"
                  aria-label={showAdminPassword ? "Hide password" : "Show password"}
                  className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2.5 -translate-y-1/2"
                  onClick={() => setShowAdminPassword((prev) => !prev)}
                >
                  {showAdminPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
            </div>
            {adminError ? (
              <p className="text-destructive text-sm" role="alert">
                {adminError}
              </p>
            ) : null}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={adminPending}>Cancel</AlertDialogCancel>
              <Button
                type="submit"
                variant={adminTarget?.action === "revoke" ? "destructive" : "default"}
                disabled={!adminPassword || adminPending}
              >
                {adminTarget?.action === "grant" ? (
                  <ShieldCheck className="size-4" />
                ) : (
                  <ShieldOff className="size-4" />
                )}
                {adminPending
                  ? adminTarget?.action === "grant"
                    ? "Granting…"
                    : "Revoking…"
                  : adminTarget?.action === "grant"
                    ? "Make platform admin"
                    : "Revoke admin"}
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
