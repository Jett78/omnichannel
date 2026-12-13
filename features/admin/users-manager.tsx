"use client";

import {
  Eye,
  EyeOff,
  MailPlus,
  Search,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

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
const SEARCH_DEBOUNCE_MS = 300;

export interface AdminUsersPageData {
  items: AdminUserRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

interface AdminUserApiRow extends Omit<AdminUserRow, "createdLabel"> {
  createdAt: string;
}

function toRow(user: AdminUserApiRow): AdminUserRow {
  return {
    ...user,
    createdLabel: new Date(user.createdAt).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
    }),
  };
}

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
 * email until they set one, grant/revoke platform admin, and delete
 * user accounts.
 *
 * Layout: New user form, then Platform admins (their own section —
 * they never appear in All users, and are not deletable there:
 * revoke first), then All users as a table. All users is
 * SERVER-paginated (20/page): search (debounced 300ms), workspace-
 * role filter, and paging fetch GET /api/admin/users, so thousands
 * of accounts never load at once. Grant/revoke/delete require the
 * acting superadmin's own password, verified server-side, and email
 * the affected user (failure is reported, never blocks the action).
 */
export function UsersManager({
  initialPlatformAdmins,
  initialPage,
  currentAdminId,
}: {
  initialPlatformAdmins: AdminUserRow[];
  initialPage: AdminUsersPageData;
  currentAdminId: string;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [createNotice, setCreateNotice] = useState<string | null>(null);
  const [createPending, setCreatePending] = useState(false);
  const [rowPending, setRowPending] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [rowNotice, setRowNotice] = useState<string | null>(null);

  const [platformAdmins, setPlatformAdmins] = useState(initialPlatformAdmins);
  const [items, setItems] = useState(initialPage.items);
  const [total, setTotal] = useState(initialPage.total);
  const [totalAll, setTotalAll] = useState(initialPage.total);
  const [totalPages, setTotalPages] = useState(initialPage.totalPages);
  const [page, setPage] = useState(initialPage.page);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<WorkspaceRole | "ALL">("ALL");

  const [adminTarget, setAdminTarget] = useState<{
    user: AdminUserRow;
    action: "grant" | "revoke";
  } | null>(null);
  const [adminPassword, setAdminPassword] = useState("");
  const [showAdminPassword, setShowAdminPassword] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [adminPending, setAdminPending] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<AdminUserRow | null>(null);
  const [deletePassword, setDeletePassword] = useState("");
  const [showDeletePassword, setShowDeletePassword] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletePending, setDeletePending] = useState(false);

  const filtersActive = debouncedSearch.trim() !== "" || roleFilter !== "ALL";
  const requestSequence = useRef(0);
  const firstRender = useRef(true);

  // Debounce search typing into one server request.
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);

  const fetchPage = useCallback(
    async (targetPage: number) => {
      const sequence = ++requestSequence.current;
      setLoading(true);
      setLoadError(null);
      try {
        const params = new URLSearchParams({
          page: String(targetPage),
          pageSize: String(PAGE_SIZE),
          role: roleFilter,
        });
        if (debouncedSearch.trim()) params.set("search", debouncedSearch.trim());
        const res = await fetch(`/api/admin/users?${params.toString()}`);
        if (sequence !== requestSequence.current) return;
        const data = (await res.json().catch(() => null)) as {
          items?: AdminUserApiRow[];
          total?: number;
          page?: number;
          totalPages?: number;
          error?: { message?: string };
        } | null;
        if (!res.ok || !data?.items) {
          throw new Error(data?.error?.message ?? "Could not load users.");
        }
        setItems(data.items.map(toRow));
        setTotal(data.total ?? 0);
        setTotalPages(data.totalPages ?? 1);
        setPage(data.page ?? targetPage);
        if (!debouncedSearch.trim() && roleFilter === "ALL") {
          setTotalAll(data.total ?? 0);
        }
      } catch (error) {
        if (sequence !== requestSequence.current) return;
        setLoadError(
          error instanceof Error ? error.message : "Could not load users.",
        );
      } finally {
        if (sequence === requestSequence.current) setLoading(false);
      }
    },
    [debouncedSearch, roleFilter],
  );

  useEffect(() => {
    // First page already arrived with the server render.
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    void fetchPage(page);
  }, [fetchPage, page]);

  function clearFilters() {
    setSearch("");
    setDebouncedSearch("");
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
    // Show the new account: reset filters and reload page 1 (the
    // fetch effect refetches if filters/page changed; force it here
    // for the already-unfiltered page-1 case).
    const wasFiltered = filtersActive || page !== 1;
    clearFilters();
    if (!wasFiltered) void fetchPage(1);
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
    const { error, data } = await requestJson(
      `/api/admin/users/${adminTarget.user.id}/platform-admin`,
      "PATCH",
      { isPlatformAdmin: adminTarget.action === "grant", password: adminPassword },
    );
    setAdminPending(false);
    if (error) {
      setAdminError(error);
      return;
    }
    const emailSent =
      (data?.user as { emailSent?: boolean } | undefined)?.emailSent !== false;
    const target = adminTarget.user;
    setRowError(null);
    setRowNotice(
      adminTarget.action === "grant"
        ? `${target.name} is now a platform admin.${emailSent ? ` A notification email was sent to ${target.email}.` : " The notification email could not be sent."}`
        : `Platform admin revoked for ${target.name}.${emailSent ? ` A notification email was sent to ${target.email}.` : " The notification email could not be sent."}`,
    );
    if (adminTarget.action === "grant") {
      setPlatformAdmins((prev) => [...prev, { ...target, isPlatformAdmin: true }]);
    } else {
      setPlatformAdmins((prev) => prev.filter((user) => user.id !== target.id));
    }
    setAdminTarget(null);
    setAdminPassword("");
    void fetchPage(page);
  }

  function openDeleteDialog(user: AdminUserRow) {
    setDeleteTarget(user);
    setDeletePassword("");
    setShowDeletePassword(false);
    setDeleteError(null);
  }

  async function submitDelete() {
    if (!deleteTarget || !deletePassword) return;
    setDeleteError(null);
    setDeletePending(true);
    const { error, data } = await requestJson(
      `/api/admin/users/${deleteTarget.id}/delete`,
      "POST",
      { password: deletePassword },
    );
    setDeletePending(false);
    if (error) {
      setDeleteError(error);
      return;
    }
    const emailSent = data?.emailSent !== false;
    setRowError(null);
    setRowNotice(
      `${deleteTarget.name} (${deleteTarget.email}) has been deleted.${emailSent ? " A notification email was sent to that address." : " The notification email could not be sent."}`,
    );
    setDeleteTarget(null);
    setDeletePassword("");
    // Refetch; if this was the last row of a later page, step back.
    void fetchPage(items.length === 1 && page > 1 ? page - 1 : page);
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
          <h3 className="text-sm font-semibold">All users ({totalAll})</h3>
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-56 flex-1 sm:max-w-xs">
              <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
              <Label htmlFor="users-search" className="sr-only">
                Search users
              </Label>
              <Input
                id="users-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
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
              {loading ? "Loading…" : `${total} of ${totalAll} user${totalAll === 1 ? "" : "s"}`}
            </span>
          </div>
        </div>

        {loadError ? (
          <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
            <p className="text-destructive text-sm" role="alert">
              {loadError}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void fetchPage(page)}
            >
              Retry
            </Button>
          </div>
        ) : totalAll === 0 && !filtersActive ? (
          <p className="text-muted-foreground px-4 py-10 text-center text-sm">No users yet.</p>
        ) : items.length === 0 && !loading ? (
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
            <div className={loading ? "overflow-x-auto opacity-60" : "overflow-x-auto"}>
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
                  {items.map((user) => (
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
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="text-destructive hover:bg-red-50 hover:text-red-700 dark:hover:bg-red-500/10 dark:hover:text-red-300"
                            onClick={() => openDeleteDialog(user)}
                          >
                            <Trash2 className="size-4" />
                            Delete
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
                page={page}
                pageCount={totalPages}
                onPageChange={setPage}
                summary={
                  total === 0 ? (
                    <>No users</>
                  ) : (
                    <>
                      Showing {(page - 1) * PAGE_SIZE + 1}–
                      {Math.min(page * PAGE_SIZE, total)} of {total} user
                      {total === 1 ? "" : "s"}
                    </>
                  )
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

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deletePending) {
            setDeleteTarget(null);
            setDeletePassword("");
            setDeleteError(null);
            setShowDeletePassword(false);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleteTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes the account {deleteTarget?.name} (
              {deleteTarget?.email}) — their sign-in, sessions, and workspace
              memberships are removed and cannot be restored. Messages they sent
              remain in conversations without an author. If they are the sole
              owner of a workspace, transfer ownership first (workspace Edit) —
              the delete will be blocked until then. A notification email is
              sent to {deleteTarget?.email}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitDelete();
            }}
            className="flex flex-col gap-3"
          >
            <div>
              <Label htmlFor="delete-user-password">Your password</Label>
              <div className="relative mt-1.5">
                <Input
                  id="delete-user-password"
                  type={showDeletePassword ? "text" : "password"}
                  value={deletePassword}
                  onChange={(e) => setDeletePassword(e.target.value)}
                  placeholder="Enter your account password to confirm"
                  autoComplete="current-password"
                  className="pr-10"
                />
                <button
                  type="button"
                  aria-label={showDeletePassword ? "Hide password" : "Show password"}
                  className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2.5 -translate-y-1/2"
                  onClick={() => setShowDeletePassword((prev) => !prev)}
                >
                  {showDeletePassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
            </div>
            {deleteError ? (
              <p className="text-destructive text-sm" role="alert">
                {deleteError}
              </p>
            ) : null}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={deletePending}>Cancel</AlertDialogCancel>
              <Button
                type="submit"
                variant="destructive"
                disabled={!deletePassword || deletePending}
              >
                <Trash2 className="size-4" />
                {deletePending ? "Deleting…" : "Delete user"}
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
