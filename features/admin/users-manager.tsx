"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  MailPlus,
  Search,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";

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
import { adminKeys, fetchAdminJson, invalidateAdminQueries } from "@/features/admin/admin-queries";
import { AdminTableSkeleton } from "@/features/admin/admin-skeletons";
import { useServerList } from "@/features/admin/use-server-list";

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

const ROLE_BADGE_VARIANT: Record<WorkspaceRole, "info" | "warning" | "secondary" | "outline"> = {
  OWNER: "info",
  ADMIN: "warning",
  AGENT: "secondary",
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

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return parts
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

function UserCell({
  user,
  isCurrentAdmin = false,
}: {
  user: AdminUserRow;
  isCurrentAdmin?: boolean;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span
        aria-hidden="true"
        className="flex size-9 shrink-0 items-center justify-center rounded-full bg-indigo-50 text-xs font-semibold text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300"
      >
        {initials(user.name)}
      </span>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 font-medium">
          <span className="truncate">{user.name}</span>
          {isCurrentAdmin ? <Badge variant="info">You</Badge> : null}
          {!user.hasPassword ? <Badge variant="warning">No password yet</Badge> : null}
          {!user.emailVerified ? <Badge variant="outline">Unverified</Badge> : null}
        </p>
        <p className="text-muted-foreground truncate text-xs">{user.email}</p>
      </div>
    </div>
  );
}

const TABLE_HEAD_CLASS =
  "bg-muted/30 text-muted-foreground border-b text-left text-[11px] font-semibold tracking-wider uppercase";

/**
 * Users (Phase B): create a customer account (set-password email is
 * sent — no password ever passes through the superadmin), resend that
 * email until they set one, grant/revoke platform admin, and delete
 * user accounts.
 *
 * Layout: New user form, then Platform admins (their own section —
 * they never appear in All users, and are not deletable there:
 * revoke first), then All users as a table. Data loads client-side
 * via React Query: platform admins whole from
 * GET /api/admin/users/platform-admins; All users SERVER-paginated
 * (20/page) via GET /api/admin/users — search (debounced 300ms),
 * workspace-role filter, and paging fetch one page, so thousands
 * of accounts never load at once. Mutations invalidate the users
 * queries. Grant/revoke/delete require the
 * acting superadmin's own password, verified server-side, and email
 * the affected user (failure is reported, never blocks the action).
 */
export function UsersManager({ currentAdminId }: { currentAdminId: string }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [createNotice, setCreateNotice] = useState<string | null>(null);
  const [createPending, setCreatePending] = useState(false);
  const [rowPending, setRowPending] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [rowNotice, setRowNotice] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<WorkspaceRole | "ALL">("ALL");
  // Unfiltered user count for the header/"X of Y" line — remembered
  // from the last unfiltered page while a filter is active.
  const [totalAll, setTotalAll] = useState(0);

  const platformAdminsQuery = useQuery({
    queryKey: adminKeys.platformAdmins,
    queryFn: () =>
      fetchAdminJson<{ items: AdminUserApiRow[] }>(
        "/api/admin/users/platform-admins",
        "Could not load platform admins.",
      ),
  });
  const platformAdmins = (platformAdminsQuery.data?.items ?? []).map(toRow);

  const {
    items: apiItems,
    total,
    totalPages,
    page,
    setPage,
    loading,
    initialLoading,
    fetching,
    loadError,
    retry,
  } = useServerList<AdminUserApiRow>({
    endpoint: "/api/admin/users",
    queryKey: ["admin", "users"],
    params: { search: debouncedSearch.trim() || undefined, role: roleFilter },
    errorMessage: "Could not load users.",
  });
  const items = apiItems.map(toRow);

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
  const totalAllDisplay = !filtersActive && !initialLoading ? total : totalAll;

  // Debounce search typing into one server request.
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search, setPage]);

  // Remember the unfiltered total for the header while a filter is
  // active (render-phase adjustment — no effect needed).
  if (!filtersActive && !fetching && !loadError && totalAll !== total) {
    setTotalAll(total);
  }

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
    // Show the new account: reset filters to page 1 and refetch.
    clearFilters();
    void invalidateAdminQueries(queryClient, "users", "overview");
  }

  async function resendSetPassword(user: AdminUserRow) {
    setRowError(null);
    setRowNotice(null);
    setRowPending(user.id);
    const { error } = await requestJson(`/api/admin/users/${user.id}/resend-set-password`, "POST");
    setRowPending(null);
    if (error) {
      setRowError(error);
      return;
    }
    setRowNotice(`Set-password email resent to ${user.email}.`);
    void invalidateAdminQueries(queryClient, "users");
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
    const emailSent = (data?.user as { emailSent?: boolean } | undefined)?.emailSent !== false;
    const target = adminTarget.user;
    setRowError(null);
    setRowNotice(
      adminTarget.action === "grant"
        ? `${target.name} is now a platform admin.${emailSent ? ` A notification email was sent to ${target.email}.` : " The notification email could not be sent."}`
        : `Platform admin revoked for ${target.name}.${emailSent ? ` A notification email was sent to ${target.email}.` : " The notification email could not be sent."}`,
    );
    setAdminTarget(null);
    setAdminPassword("");
    // The user moves between the Platform admins and All users
    // sections — the "users" scope covers both queries (the
    // platform-admins key is nested under it), plus overview counts.
    void invalidateAdminQueries(queryClient, "users", "overview");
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
    if (items.length === 1 && page > 1) setPage(page - 1);
    void invalidateAdminQueries(queryClient, "users", "overview");
  }

  return (
    <div className="flex min-w-0 flex-col gap-5 sm:gap-6">
      <section className="bg-card min-w-0 rounded-xl border p-5 sm:p-6" aria-label="Create user">
        <h3 className="text-base font-semibold tracking-tight">New user</h3>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm leading-relaxed">
          Creates the account and emails them a link to set their own password (valid 7 days).
        </p>
        <form
          onSubmit={(e) => void createUser(e)}
          className="mt-5 flex flex-wrap items-start gap-x-4 gap-y-4"
        >
          <div className="min-w-0 flex-1 basis-48">
            <Label htmlFor="user-name">Full name</Label>
            <Input
              id="user-name"
              className="mt-1.5"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Full name"
              autoComplete="name"
              required
              minLength={2}
              maxLength={100}
            />
          </div>
          <div className="min-w-0 flex-1 basis-56">
            <Label htmlFor="user-email">Email</Label>
            <Input
              id="user-email"
              className="mt-1.5"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="customer@company.com"
              autoComplete="email"
              aria-describedby="user-email-help"
              required
            />
            <p id="user-email-help" className="text-muted-foreground mt-1.5 text-xs">
              The set-password link goes to this address.
            </p>
          </div>
          <Button type="submit" disabled={createPending} className="w-full sm:mt-5 sm:w-auto">
            <UserPlus className="size-4" />
            {createPending ? "Creating…" : "Create user"}
          </Button>
        </form>
        {createError ? (
          <p
            className="border-destructive/40 bg-destructive/5 text-destructive mt-4 flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-sm"
            role="alert"
          >
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {createError}
          </p>
        ) : null}
        {createNotice ? (
          <p
            className="mt-4 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300"
            role="status"
          >
            <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {createNotice}
          </p>
        ) : null}
      </section>

      {rowError ? (
        <p
          className="border-destructive/40 bg-destructive/5 text-destructive flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-sm"
          role="alert"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {rowError}
        </p>
      ) : null}
      {rowNotice ? (
        <p
          className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300"
          role="status"
        >
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {rowNotice}
        </p>
      ) : null}

      <section className="bg-card min-w-0 rounded-xl border" aria-label="Platform admins">
        <div className="border-b px-5 py-4 sm:px-6">
          <h3 className="flex flex-wrap items-center gap-2 text-base font-semibold tracking-tight">
            <ShieldCheck
              className="size-4 text-indigo-600 dark:text-indigo-300"
              aria-hidden="true"
            />
            Platform admins
            {platformAdminsQuery.isPending || platformAdminsQuery.isError ? null : (
              <Badge variant="muted" className="tabular-nums">
                {platformAdmins.length}
              </Badge>
            )}
          </h3>
          <p className="text-muted-foreground mt-1 text-sm">
            Full access to every customer and subscription in this console. Grant it only to people
            you fully trust.
          </p>
        </div>
        {platformAdminsQuery.isPending ? (
          <AdminTableSkeleton />
        ) : platformAdminsQuery.isError ? (
          <div className="flex flex-col items-center gap-2 px-5 py-12 text-center">
            <span className="bg-destructive/10 text-destructive flex size-10 items-center justify-center rounded-xl">
              <AlertCircle className="size-5" aria-hidden="true" />
            </span>
            <p className="text-sm font-medium">Could not load platform admins</p>
            <p className="text-muted-foreground max-w-sm text-sm" role="alert">
              {platformAdminsQuery.error instanceof Error
                ? platformAdminsQuery.error.message
                : "Could not load platform admins."}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void platformAdminsQuery.refetch()}
            >
              Retry
            </Button>
          </div>
        ) : platformAdmins.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-5 py-12 text-center">
            <span className="bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-xl">
              <ShieldCheck className="size-5" aria-hidden="true" />
            </span>
            <p className="text-sm font-medium">No platform admins</p>
            <p className="text-muted-foreground max-w-sm text-sm">
              Grant platform admin from the All users list below.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto [contain:paint]">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className={TABLE_HEAD_CLASS}>
                  <th scope="col" className="px-5 py-2.5 sm:px-6">
                    User
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    Roles
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right">
                    Workspaces
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    Since
                  </th>
                  <th scope="col" className="px-5 py-2.5 text-right sm:px-6">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {platformAdmins.map((user) => (
                  <tr key={user.id} className="hover:bg-muted/30 transition-colors">
                    <td className="px-5 py-3 sm:px-6">
                      <UserCell user={user} isCurrentAdmin={user.id === currentAdminId} />
                    </td>
                    <td className="px-3 py-3">
                      <RoleBadges roles={user.roles} />
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">{user.workspaceCount}</td>
                    <td className="text-muted-foreground px-3 py-3 whitespace-nowrap tabular-nums">
                      {user.createdLabel}
                    </td>
                    <td className="px-5 py-3 sm:px-6">
                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          aria-label={`Revoke platform admin from ${user.name}`}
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

      <section className="bg-card min-w-0 rounded-xl border" aria-label="All users">
        <div className="flex flex-col gap-3 border-b px-5 py-4 sm:px-6">
          <h3 className="flex flex-wrap items-center gap-2 text-base font-semibold tracking-tight">
            All users
            {initialLoading || loadError ? null : (
              <Badge variant="muted" className="tabular-nums">
                {totalAllDisplay}
              </Badge>
            )}
          </h3>
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-0 flex-1 basis-56 sm:max-w-xs">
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
                aria-pressed={roleFilter === value}
                onClick={() => {
                  setRoleFilter(value);
                  setPage(1);
                }}
                className={
                  roleFilter === value
                    ? "bg-primary text-primary-foreground focus-visible:ring-ring/50 inline-flex h-8 items-center rounded-full px-3 text-xs font-medium outline-none focus-visible:ring-[3px]"
                    : "bg-card text-muted-foreground hover:text-foreground hover:border-primary/40 focus-visible:ring-ring/50 inline-flex h-8 items-center rounded-full border px-3 text-xs font-medium outline-none transition-colors focus-visible:ring-[3px]"
                }
              >
                {label}
              </button>
            ))}
            <span className="text-muted-foreground ml-auto text-xs tabular-nums">
              {loading
                ? "Loading…"
                : `${total} of ${totalAllDisplay} user${totalAllDisplay === 1 ? "" : "s"}`}
            </span>
          </div>
        </div>

        {loadError ? (
          <div className="flex flex-col items-center gap-2 px-5 py-12 text-center">
            <span className="bg-destructive/10 text-destructive flex size-10 items-center justify-center rounded-xl">
              <AlertCircle className="size-5" aria-hidden="true" />
            </span>
            <p className="text-sm font-medium">Could not load users</p>
            <p className="text-muted-foreground max-w-sm text-sm" role="alert">
              {loadError}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-1"
              onClick={() => void retry()}
            >
              Retry
            </Button>
          </div>
        ) : initialLoading ? (
          <AdminTableSkeleton />
        ) : total === 0 && !filtersActive ? (
          <div className="flex flex-col items-center gap-2 px-5 py-12 text-center">
            <span className="bg-indigo-50 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-300 flex size-10 items-center justify-center rounded-xl">
              <Users className="size-5" aria-hidden="true" />
            </span>
            <p className="text-sm font-medium">No users yet</p>
            <p className="text-muted-foreground max-w-sm text-sm">
              Create the first account above — they get an email to set their own password.
            </p>
          </div>
        ) : items.length === 0 && !loading ? (
          <div className="flex flex-col items-center gap-2 px-5 py-12 text-center">
            <span className="bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-xl">
              <Search className="size-5" aria-hidden="true" />
            </span>
            <p className="text-sm font-medium">No matches</p>
            <p className="text-muted-foreground max-w-sm text-sm">
              No users match this search and filters.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-1"
              onClick={clearFilters}
            >
              <X className="size-4" />
              Clear filters
            </Button>
          </div>
        ) : (
          <>
            <div
              aria-busy={loading || undefined}
              className={
                loading
                  ? "overflow-x-auto [contain:paint] opacity-60 transition-opacity"
                  : "overflow-x-auto [contain:paint] transition-opacity"
              }
            >
              <table className="w-full min-w-[760px] text-sm">
                <thead>
                  <tr className={TABLE_HEAD_CLASS}>
                    <th scope="col" className="px-5 py-2.5 sm:px-6">
                      User
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      Roles
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right">
                      Workspaces
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      Since
                    </th>
                    <th scope="col" className="px-5 py-2.5 text-right sm:px-6">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {items.map((user) => (
                    <tr key={user.id} className="hover:bg-muted/30 transition-colors">
                      <td className="px-5 py-3 sm:px-6">
                        <UserCell user={user} />
                      </td>
                      <td className="px-3 py-3">
                        <RoleBadges roles={user.roles} />
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums">{user.workspaceCount}</td>
                      <td className="text-muted-foreground px-3 py-3 whitespace-nowrap tabular-nums">
                        {user.createdLabel}
                      </td>
                      <td className="px-5 py-3 sm:px-6">
                        <div className="flex flex-wrap justify-end gap-2">
                          {!user.hasPassword ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={rowPending === user.id}
                              aria-label={`Resend set-password email to ${user.name}`}
                              onClick={() => void resendSetPassword(user)}
                            >
                              <MailPlus className="size-4" />
                              {rowPending === user.id ? "Resending…" : "Resend set-password"}
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            aria-label={`Make ${user.name} a platform admin`}
                            onClick={() => openAdminDialog(user, "grant")}
                          >
                            <ShieldCheck className="size-4" />
                            Make platform admin
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                            aria-label={`Delete ${user.name}`}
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
            <div className="border-t px-5 py-3.5 sm:px-6">
              <PaginationBar
                page={page}
                pageCount={totalPages}
                onPageChange={setPage}
                summary={
                  total === 0 ? (
                    <>No users</>
                  ) : (
                    <>
                      Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of{" "}
                      {total} user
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
                  {adminTarget.user.name} ({adminTarget.user.email}) will get full access to this
                  admin console — every customer organization, workspace, and subscription,
                  including deletion actions. Only grant this to someone you fully trust.
                </>
              ) : (
                <>
                  {adminTarget?.user.name} ({adminTarget?.user.email}) will immediately lose access
                  to this admin console and every customer in it. Their own workspace access is
                  unaffected. You can grant it again later.
                </>
              )}
            </AlertDialogDescription>
            {adminTarget?.action === "grant" ? (
              <p className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                This is the highest access level on the platform — there is no read-only admin role.
              </p>
            ) : null}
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
                  aria-describedby={
                    adminError
                      ? "platform-admin-password-help platform-admin-error"
                      : "platform-admin-password-help"
                  }
                  aria-invalid={adminError ? true : undefined}
                  className="pr-10"
                />
                <button
                  type="button"
                  aria-label={showAdminPassword ? "Hide password" : "Show password"}
                  className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 absolute top-1/2 right-2.5 -translate-y-1/2 rounded-sm outline-none focus-visible:ring-[3px]"
                  onClick={() => setShowAdminPassword((prev) => !prev)}
                >
                  {showAdminPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
              <p id="platform-admin-password-help" className="text-muted-foreground mt-1.5 text-xs">
                Confirm with your own account password — nothing changes until it checks out.
              </p>
            </div>
            {adminError ? (
              <p
                id="platform-admin-error"
                className="border-destructive/40 bg-destructive/5 text-destructive flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-sm"
                role="alert"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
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
              This permanently deletes the account {deleteTarget?.name} ({deleteTarget?.email}) —
              their sign-in, sessions, and workspace memberships are removed and cannot be restored.
              Messages they sent remain in conversations without an author. If they are the sole
              owner of a workspace, transfer ownership first (workspace Edit) — the delete will be
              blocked until then. A notification email is sent to {deleteTarget?.email}.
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
                  aria-describedby={
                    deleteError
                      ? "delete-user-password-help delete-user-error"
                      : "delete-user-password-help"
                  }
                  aria-invalid={deleteError ? true : undefined}
                  className="pr-10"
                />
                <button
                  type="button"
                  aria-label={showDeletePassword ? "Hide password" : "Show password"}
                  className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 absolute top-1/2 right-2.5 -translate-y-1/2 rounded-sm outline-none focus-visible:ring-[3px]"
                  onClick={() => setShowDeletePassword((prev) => !prev)}
                >
                  {showDeletePassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
              <p id="delete-user-password-help" className="text-muted-foreground mt-1.5 text-xs">
                Confirm with your own account password — nothing changes until it checks out.
              </p>
            </div>
            {deleteError ? (
              <p
                id="delete-user-error"
                className="border-destructive/40 bg-destructive/5 text-destructive flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-sm"
                role="alert"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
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
