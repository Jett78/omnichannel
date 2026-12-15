"use client";

import {
  AlertCircle,
  Building2,
  CheckCircle2,
  Eye,
  EyeOff,
  Layers,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { PaginationBar } from "@/components/pagination-bar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  adminKeys,
  adminListUrl,
  DELETED_ORGANIZATIONS_PARAMS,
  fetchAdminJson,
  invalidateAdminQueries,
  ORGANIZATIONS_DEFAULT_PARAMS,
  plansOptions,
  type ServerListPageData,
} from "@/features/admin/admin-queries";
import {
  DEFAULT_PLAN_DURATION,
  PlanDurationFields,
  planDurationPayload,
  type PlanDuration,
} from "@/features/admin/plan-duration-fields";
import { AdminListSkeleton } from "@/features/admin/admin-skeletons";
import { UserPicker } from "@/features/admin/user-picker";
import {
  ADMIN_PAGE_SIZE,
  SEARCH_DEBOUNCE_MS,
  useServerList,
} from "@/features/admin/use-server-list";
import { SuspendedBadge, WorkspaceAdminActions } from "@/features/admin/workspace-admin-actions";

export interface AdminOrganizationRow {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  workspaceCount: number;
  memberCount: number;
  /** True when the acting admin belongs to one of its workspaces. */
  currentAdminIsMember: boolean;
  /** Current plan name + subscription status, null when unassigned. */
  planName: string | null;
  planStatus: string | null;
  /** Effective workspaces.max (null = unlimited or no plan). */
  workspaceLimit: number | null;
  enforcementMode: string;
  /** Nested list capped server-side; workspaceCount is the true total. */
  workspacesTruncated?: boolean;
  workspaces: {
    id: string;
    name: string;
    slug: string;
    suspendedAt: string | Date | null;
    suspendedByEmail: string | null;
    suspensionReason: string | null;
    owner: { id: string; name: string; email: string } | null;
    memberCount: number;
    channelCount: number;
  }[];
}

export interface AdminDeletedOrganizationRow {
  id: string;
  name: string;
  slug: string;
  /** Plan at deletion time (current subscription), for the plan filter. */
  planName: string | null;
  planStatus: string | null;
  workspaceCount: number;
  channelCount: number;
  conversationCount: number;
  deletedAt: string | null;
  deletedByEmail: string | null;
}

async function postJson(url: string, body: unknown): Promise<string | null> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.ok) return null;
  const data = (await res.json().catch(() => null)) as {
    error?: { message?: string };
  } | null;
  return data?.error?.message ?? "Something went wrong. Please try again.";
}

function dateLabel(value: string | Date | null): string {
  return value
    ? new Date(value).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "";
}

/** Plan badge colour follows subscription status, not just plan name. */
function planBadgeClass(status: string | null): string {
  if (status === "ACTIVE")
    return "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400";
  if (status === "PAST_DUE")
    return "bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-400";
  if (status === "READ_ONLY" || status === "SUSPENDED")
    return "bg-red-50 text-red-700 dark:bg-red-500/10 dark:text-red-300";
  return "bg-muted text-muted-foreground";
}

function planStatusLabel(status: string | null): string {
  return status ? status.replaceAll("_", " ") : "";
}

interface OnboardResult {
  organization: { name: string };
  owner: { name: string; email: string; created: boolean; emailSent: boolean | null };
  workspace: { name: string };
  subscription: {
    planName: string;
    billingInterval: string;
    currentPeriodEnd: string | null;
  } | null;
}

interface OnboardPlanOption {
  id: string;
  name: string;
  version: number;
  status: string;
  isPublic: boolean;
}

/** Soft-deleted organizations with Restore — shared by the Deleted
 * filter view and the bottom Deleted organizations section. */
function DeletedOrganizationsList({
  organizations,
  restorePending,
  restoreError,
  onRestore,
  onPurge,
}: {
  organizations: AdminDeletedOrganizationRow[];
  restorePending: string | null;
  restoreError: string | null;
  onRestore: (organizationId: string) => void;
  onPurge: (organization: AdminDeletedOrganizationRow) => void;
}) {
  return (
    <section aria-label="Deleted organizations" className="flex min-w-0 flex-col gap-2.5">
      <div>
        <h3 className="flex flex-wrap items-center gap-2 text-base font-semibold tracking-tight">
          <Trash2 className="text-muted-foreground size-4" aria-hidden="true" />
          Deleted organizations
          <Badge variant="muted" className="tabular-nums">
            {organizations.length}
          </Badge>
        </h3>
        <p className="text-muted-foreground mt-0.5 text-sm">
          Access is cut but data is kept — restore brings everything back.
        </p>
      </div>
      <ul className="bg-card divide-y overflow-hidden rounded-xl border">
        {organizations.map((organization) => (
          <li
            key={organization.id}
            className="hover:bg-muted/30 flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3.5 transition-colors sm:px-6"
          >
            <span className="min-w-0 flex-1 basis-56">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="truncate text-sm font-medium">{organization.name}</span>
                <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700 dark:bg-red-500/10 dark:text-red-300">
                  Deleted
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-medium ${planBadgeClass(organization.planStatus)}`}
                >
                  {organization.planName
                    ? organization.planStatus
                      ? `${organization.planName} · ${planStatusLabel(organization.planStatus)}`
                      : organization.planName
                    : "No plan assigned"}
                </span>
              </span>
              <span className="text-muted-foreground mt-0.5 block text-xs tabular-nums">
                <span className="font-mono">/{organization.slug}</span> · Deleted{" "}
                {dateLabel(organization.deletedAt)}
                {organization.deletedByEmail ? ` by ${organization.deletedByEmail}` : ""} ·{" "}
                {organization.workspaceCount} workspace
                {organization.workspaceCount === 1 ? "" : "s"} · {organization.channelCount} channel
                {organization.channelCount === 1 ? "" : "s"} · {organization.conversationCount}{" "}
                conversation
                {organization.conversationCount === 1 ? "" : "s"}
              </span>
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={restorePending === organization.id}
              aria-label={`Restore ${organization.name}`}
              onClick={() => onRestore(organization.id)}
            >
              <RotateCcw className="size-4" />
              {restorePending === organization.id ? "Restoring…" : "Restore"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              aria-label={`Permanently delete ${organization.name}`}
              onClick={() => onPurge(organization)}
            >
              <Trash2 className="size-4" />
              Delete permanently
            </Button>
          </li>
        ))}
      </ul>
      {restoreError ? (
        <p
          className="border-destructive/40 bg-destructive/5 text-destructive flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-sm"
          role="alert"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {restoreError}
        </p>
      ) : null}
    </section>
  );
}

/**
 * Organizations (Phase B): create a customer organization, then create
 * workspaces under it with an existing user as owner. Provisioning
 * order is organization → user (Users page) → workspace.
 */
export function OrganizationsManager() {
  const queryClient = useQueryClient();
  const [onboard, setOnboard] = useState({
    organizationName: "",
    ownerName: "",
    ownerEmail: "",
    workspaceName: "",
  });
  const [onboardPlan, setOnboardPlan] = useState<{ planId: string; duration: PlanDuration }>({
    planId: "",
    duration: DEFAULT_PLAN_DURATION,
  });
  const [onboardError, setOnboardError] = useState<string | null>(null);
  const [onboardNotice, setOnboardNotice] = useState<string | null>(null);
  const [onboardPending, setOnboardPending] = useState(false);
  const [workspaceDrafts, setWorkspaceDrafts] = useState<
    Record<string, { name: string; ownerUserId: string }>
  >({});
  const [workspaceErrors, setWorkspaceErrors] = useState<Record<string, string | null>>({});
  const [workspacePending, setWorkspacePending] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminOrganizationRow | null>(null);
  const [deletePassword, setDeletePassword] = useState("");
  const [showDeletePassword, setShowDeletePassword] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [restorePending, setRestorePending] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<AdminDeletedOrganizationRow | null>(null);
  const [purgePassword, setPurgePassword] = useState("");
  const [showPurgePassword, setShowPurgePassword] = useState(false);
  const [purgeError, setPurgeError] = useState<string | null>(null);
  const [purgePending, setPurgePending] = useState(false);
  // Search + status/plan filters run on the SERVER (20/page, like
  // Users) — thousands of organizations never load at once.
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState(ORGANIZATIONS_DEFAULT_PARAMS.status ?? "ALL");
  const [planFilter, setPlanFilter] = useState(ORGANIZATIONS_DEFAULT_PARAMS.plan ?? "ALL");
  const filtersActive =
    debouncedSearch.trim() !== "" || statusFilter !== "ALL" || planFilter !== "ALL";
  const isDeletedView = statusFilter === "DELETED";

  const list = useServerList<AdminOrganizationRow | AdminDeletedOrganizationRow>({
    endpoint: "/api/admin/organizations",
    // Initial params match ORGANIZATIONS_DEFAULT_PARAMS (search
    // hashes away when undefined) so the sidebar prefetch hits.
    params: {
      search: debouncedSearch.trim() || undefined,
      status: statusFilter,
      plan: planFilter,
    },
    errorMessage: "Could not load organizations.",
    queryKey: ["admin", "organizations"],
  });
  const { setPage } = list;

  // Debounce search typing into one server request, back to page 1.
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search, setPage]);

  function clearFilters() {
    setSearch("");
    setDebouncedSearch("");
    setStatusFilter("ALL");
    setPlanFilter("ALL");
    setPage(1);
  }

  // Bottom "Deleted organizations" section: first page only, with a
  // jump into the Deleted filter view for the rest. Key shape matches
  // useServerList ([...base, params, page]) with the DELETED params,
  // so it shares the cache entry with the Deleted filter view's
  // page 1 and invalidates together with the main list. Preview
  // failure is best-effort — the Deleted view is authoritative — so
  // errors just leave the section empty.
  const deletedPreviewQuery = useQuery({
    queryKey: [...adminKeys.organizations(DELETED_ORGANIZATIONS_PARAMS), 1],
    queryFn: async (): Promise<ServerListPageData<AdminDeletedOrganizationRow>> => {
      const data = await fetchAdminJson<ServerListPageData<AdminDeletedOrganizationRow>>(
        adminListUrl("/api/admin/organizations", DELETED_ORGANIZATIONS_PARAMS, 1),
        "Could not load deleted organizations.",
      );
      if (!Array.isArray(data.items)) {
        throw new Error("Could not load deleted organizations.");
      }
      return data;
    },
  });
  const deletedPreview: ServerListPageData<AdminDeletedOrganizationRow> =
    deletedPreviewQuery.data ?? {
      items: [],
      total: 0,
      page: 1,
      pageSize: ADMIN_PAGE_SIZE,
      totalPages: 1,
    };

  // Every mutation refreshes the whole organizations area: main
  // list (all filter/page variants) + deleted preview share the
  // ["admin", "organizations"] prefix. Workspaces/overview counts
  // change too (onboard/delete/restore/purge), so drop those as well.
  const refreshAll = useCallback(() => {
    void invalidateAdminQueries(
      queryClient,
      "organizations",
      "workspaces",
      "overview",
      "subscriptions",
      "usage",
    );
  }, [queryClient]);

  // Published plans for the optional onboard plan picker.
  const plansQuery = useQuery(plansOptions<{ plans: OnboardPlanOption[] }>());
  const publishedPlans = (plansQuery.data?.plans ?? []).filter(
    (plan) => plan.status === "PUBLISHED",
  );

  const planNames = (list.meta.planNames as string[] | undefined) ?? [];
  const hasNoPlan = Boolean(list.meta.hasNoPlan);
  const scopeTotal = (list.meta.scopeTotal as number | undefined) ?? list.total;
  const aliveTotal = (list.meta.aliveTotal as number | undefined) ?? 0;
  const deletedTotal = (list.meta.deletedTotal as number | undefined) ?? deletedPreview.total;
  const visibleOrganizations = isDeletedView ? [] : (list.items as AdminOrganizationRow[]);
  const visibleDeletedOrganizations = isDeletedView
    ? (list.items as AdminDeletedOrganizationRow[])
    : [];

  async function onboardCustomer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setOnboardError(null);
    setOnboardNotice(null);
    const duration = onboardPlan.planId ? planDurationPayload(onboardPlan.duration) : null;
    if (onboardPlan.planId && !duration) {
      setOnboardError("Pick a future expiry date for the paid duration.");
      return;
    }
    setOnboardPending(true);
    const res = await fetch("/api/admin/organizations/onboard", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...onboard,
        ...(onboardPlan.planId && duration
          ? {
              planId: onboardPlan.planId,
              billingInterval: duration.billingInterval,
              currentPeriodEnd: duration.currentPeriodEnd,
            }
          : {}),
      }),
    });
    const data = (await res.json().catch(() => null)) as
      (OnboardResult & { error?: { message?: string } }) | null;
    setOnboardPending(false);
    if (!res.ok || !data) {
      setOnboardError(data?.error?.message ?? "Something went wrong. Please try again.");
      // A partial failure may still have created the organization —
      // refresh so it shows at the top of the list either way.
      clearFilters();
      refreshAll();
      return;
    }
    const ownerNote = data.owner.created
      ? data.owner.emailSent === false
        ? `Owner account created for ${data.owner.email}, but the set-password email could not be sent — resend it from the Users page.`
        : `A set-password email was sent to ${data.owner.email}.`
      : data.owner.emailSent === true
        ? `Existing account ${data.owner.email} was made the owner — it had no password yet, so a set-password email was sent.`
        : data.owner.emailSent === false
          ? `Existing account ${data.owner.email} was made the owner, but the set-password email could not be sent — resend it from the Users page.`
          : `Existing account ${data.owner.email} was made the owner — no email sent.`;
    const planNote = data.subscription
      ? ` ${data.subscription.planName} plan assigned${
          data.subscription.currentPeriodEnd
            ? `, expires ${new Date(data.subscription.currentPeriodEnd).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kathmandu" })}`
            : ""
        }.`
      : " No plan assigned — assign one from Subscriptions when they pay.";
    setOnboardNotice(
      `Onboarded "${data.organization.name}" with workspace "${data.workspace.name}". ${ownerNote}${planNote}`,
    );
    setOnboard({ organizationName: "", ownerName: "", ownerEmail: "", workspaceName: "" });
    setOnboardPlan({ planId: "", duration: DEFAULT_PLAN_DURATION });
    clearFilters();
    refreshAll();
  }

  async function createWorkspace(organizationId: string) {
    const draft = workspaceDrafts[organizationId] ?? { name: "", ownerUserId: "" };
    if (!draft.ownerUserId) {
      setWorkspaceErrors((prev) => ({
        ...prev,
        [organizationId]: "Choose the workspace owner.",
      }));
      return;
    }
    setWorkspaceErrors((prev) => ({ ...prev, [organizationId]: null }));
    setWorkspacePending(organizationId);
    const error = await postJson(`/api/admin/organizations/${organizationId}/workspaces`, draft);
    setWorkspacePending(null);
    if (error) {
      setWorkspaceErrors((prev) => ({ ...prev, [organizationId]: error }));
      return;
    }
    setWorkspaceDrafts((prev) => ({ ...prev, [organizationId]: { name: "", ownerUserId: "" } }));
    refreshAll();
  }

  async function deleteOrganization() {
    if (!deleteTarget || !deletePassword) return;
    setDeleteError(null);
    setDeletePending(true);
    const error = await postJson(`/api/admin/organizations/${deleteTarget.id}/delete`, {
      password: deletePassword,
    });
    setDeletePending(false);
    if (error) {
      // Wrong password (or throttled): keep the dialog open, clear the
      // field, nothing was deleted.
      setDeleteError(error);
      setDeletePassword("");
      return;
    }
    setDeleteTarget(null);
    setDeletePassword("");
    setShowDeletePassword(false);
    refreshAll();
  }

  async function restoreOrganization(organizationId: string) {
    setRestoreError(null);
    setRestorePending(organizationId);
    const error = await postJson(`/api/admin/organizations/${organizationId}/restore`, {});
    setRestorePending(null);
    if (error) {
      setRestoreError(error);
      return;
    }
    refreshAll();
  }

  async function purgeOrganization() {
    if (!purgeTarget || !purgePassword) return;
    setPurgeError(null);
    setPurgePending(true);
    const error = await postJson(`/api/admin/organizations/${purgeTarget.id}/purge`, {
      password: purgePassword,
    });
    setPurgePending(false);
    if (error) {
      // Wrong password (or throttled): keep the dialog open, clear the
      // field, nothing was deleted.
      setPurgeError(error);
      setPurgePassword("");
      return;
    }
    setPurgeTarget(null);
    setPurgePassword("");
    setShowPurgePassword(false);
    refreshAll();
  }

  return (
    <div className="flex min-w-0 flex-col gap-5 sm:gap-6">
      <section className="bg-card min-w-0 rounded-xl border p-5 sm:p-6" aria-label="Onboard customer">
        <h3 className="text-base font-semibold tracking-tight">Onboard customer</h3>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm leading-relaxed">
          Creates the organization, the owner&apos;s account and their workspace in one go. The
          owner gets an email to set their own password (valid 7 days); if that email already has an
          account, it becomes the owner instead.
        </p>
        <form
          onSubmit={(e) => void onboardCustomer(e)}
          className="mt-5 grid gap-x-4 gap-y-4 sm:grid-cols-2"
        >
          <div>
            <Label htmlFor="onboard-org-name">Organization name</Label>
            <Input
              id="onboard-org-name"
              className="mt-1.5"
              value={onboard.organizationName}
              onChange={(e) =>
                setOnboard((prev) => ({ ...prev, organizationName: e.target.value }))
              }
              placeholder="Customer / company name"
              required
              minLength={2}
              maxLength={80}
            />
          </div>
          <div>
            <Label htmlFor="onboard-workspace-name">Workspace name</Label>
            <Input
              id="onboard-workspace-name"
              className="mt-1.5"
              value={onboard.workspaceName}
              onChange={(e) => setOnboard((prev) => ({ ...prev, workspaceName: e.target.value }))}
              placeholder="e.g. same as organization"
              required
              minLength={2}
              maxLength={80}
            />
          </div>
          <div>
            <Label htmlFor="onboard-owner-name">Owner name</Label>
            <Input
              id="onboard-owner-name"
              className="mt-1.5"
              value={onboard.ownerName}
              onChange={(e) => setOnboard((prev) => ({ ...prev, ownerName: e.target.value }))}
              placeholder="Full name"
              required
              minLength={2}
              maxLength={100}
            />
          </div>
          <div>
            <Label htmlFor="onboard-owner-email">Owner email</Label>
            <Input
              id="onboard-owner-email"
              className="mt-1.5"
              type="email"
              value={onboard.ownerEmail}
              onChange={(e) => setOnboard((prev) => ({ ...prev, ownerEmail: e.target.value }))}
              placeholder="customer@company.com"
              autoComplete="email"
              aria-describedby="onboard-owner-email-help"
              required
            />
            <p id="onboard-owner-email-help" className="text-muted-foreground mt-1.5 text-xs">
              They set their own password from the email link — no password passes through you.
            </p>
          </div>
          <div>
            <Label htmlFor="onboard-plan">Plan (optional)</Label>
            <select
              id="onboard-plan"
              className="border-input bg-background focus-visible:ring-ring/50 mt-1.5 h-9 w-full rounded-md border px-3 text-sm outline-none focus-visible:ring-[3px]"
              value={onboardPlan.planId}
              onChange={(e) => setOnboardPlan((prev) => ({ ...prev, planId: e.target.value }))}
            >
              <option value="">No plan — assign later</option>
              {publishedPlans.map((plan) => (
                <option key={plan.id} value={plan.id}>
                  {plan.name} (v{plan.version})
                </option>
              ))}
            </select>
          </div>
          {onboardPlan.planId ? (
            <div className="flex flex-wrap items-end gap-3">
              <PlanDurationFields
                idPrefix="onboard"
                value={onboardPlan.duration}
                onChange={(duration) => setOnboardPlan((prev) => ({ ...prev, duration }))}
              />
            </div>
          ) : (
            <p className="text-muted-foreground self-end pb-2 text-xs leading-relaxed">
              Pick a plan if the customer has already paid — then choose how many months, or a
              custom expiry date.
            </p>
          )}
          <div className="border-t pt-4 sm:col-span-2">
            <Button type="submit" disabled={onboardPending} className="w-full sm:w-auto">
              <UserPlus className="size-4" />
              {onboardPending ? "Onboarding…" : "Onboard customer"}
            </Button>
          </div>
        </form>
        {onboardError ? (
          <p
            className="border-destructive/40 bg-destructive/5 text-destructive mt-4 flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-sm"
            role="alert"
          >
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {onboardError}
          </p>
        ) : null}
        {onboardNotice ? (
          <p
            className="mt-4 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300"
            role="status"
          >
            <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {onboardNotice}
          </p>
        ) : null}
      </section>

      {list.initialLoading || aliveTotal > 0 || deletedTotal > 0 ? (
        <section
          className="bg-card flex flex-col gap-3 rounded-xl border p-5 sm:p-6"
          aria-label="Search and filter organizations"
        >
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-0 flex-1 basis-56">
              <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
              <Label htmlFor="org-search" className="sr-only">
                Search organizations
              </Label>
              <Input
                id="org-search"
                className="pl-8"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by organization or workspace name…"
              />
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="org-plan-filter" className="text-muted-foreground text-xs">
                Plan
              </Label>
              <select
                id="org-plan-filter"
                className="border-input bg-background focus-visible:ring-ring/50 h-9 rounded-md border px-3 text-sm outline-none focus-visible:ring-[3px]"
                value={planFilter}
                onChange={(e) => {
                  setPlanFilter(e.target.value);
                  setPage(1);
                }}
              >
                <option value="ALL">All plans</option>
                {planNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
                {hasNoPlan ? <option value="NO_PLAN">No plan</option> : null}
              </select>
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
            aria-label="Filter by status"
          >
            {["ALL", "ACTIVE", "PAST_DUE", "READ_ONLY", "SUSPENDED", "NO_PLAN", "DELETED"].map(
              (value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={statusFilter === value}
                  onClick={() => {
                    setStatusFilter(value);
                    setPage(1);
                  }}
                  className={
                    value === "DELETED"
                      ? statusFilter === value
                        ? "focus-visible:ring-ring/50 inline-flex h-8 items-center rounded-full bg-red-600 px-3 text-xs font-medium text-white outline-none focus-visible:ring-[3px]"
                        : "bg-card focus-visible:ring-ring/50 inline-flex h-8 items-center rounded-full border border-red-200 px-3 text-xs font-medium text-red-600 outline-none transition-colors hover:bg-red-50 hover:text-red-700 focus-visible:ring-[3px] dark:border-red-500/30 dark:text-red-400 dark:hover:bg-red-500/10 dark:hover:text-red-300"
                      : statusFilter === value
                        ? "bg-primary text-primary-foreground focus-visible:ring-ring/50 inline-flex h-8 items-center rounded-full px-3 text-xs font-medium outline-none focus-visible:ring-[3px]"
                        : "bg-card text-muted-foreground hover:text-foreground hover:border-primary/40 focus-visible:ring-ring/50 inline-flex h-8 items-center rounded-full border px-3 text-xs font-medium outline-none transition-colors focus-visible:ring-[3px]"
                  }
                >
                  {value === "ALL"
                    ? "All"
                    : value === "NO_PLAN"
                      ? "No plan"
                      : value === "DELETED"
                        ? "Deleted"
                        : value.replaceAll("_", " ")}
                </button>
              ),
            )}
            <span className="text-muted-foreground ml-auto text-xs tabular-nums">
              {list.loading
                ? "Loading…"
                : isDeletedView
                  ? `${list.total} of ${scopeTotal} deleted organization${scopeTotal === 1 ? "" : "s"}`
                  : `${list.total} of ${scopeTotal} organization${scopeTotal === 1 ? "" : "s"}`}
            </span>
          </div>
        </section>
      ) : null}

      {list.loadError ? (
        <div className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-3 rounded-xl border px-5 py-4">
          <p className="text-destructive flex items-start gap-2 text-sm" role="alert">
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {list.loadError}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={list.retry}>
            Retry
          </Button>
        </div>
      ) : null}

      {list.initialLoading ? (
        <AdminListSkeleton />
      ) : (
        <div
          aria-busy={list.loading || undefined}
          className={
            list.loading
              ? "flex min-w-0 flex-col gap-5 opacity-60 transition-opacity sm:gap-6"
              : "flex min-w-0 flex-col gap-5 transition-opacity sm:gap-6"
          }
        >
          {isDeletedView ? (
            deletedTotal === 0 ? (
              <div className="bg-card flex flex-col items-center gap-2 rounded-xl border px-5 py-12 text-center">
                <span className="bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-xl">
                  <Trash2 className="size-5" aria-hidden="true" />
                </span>
                <p className="text-sm font-medium">No deleted organizations</p>
                <p className="text-muted-foreground max-w-sm text-sm">
                  Deleted organizations land here, where they can be restored or permanently
                  removed.
                </p>
              </div>
            ) : visibleDeletedOrganizations.length === 0 ? (
              <div className="bg-card flex flex-col items-center gap-2 rounded-xl border px-5 py-12 text-center">
                <span className="bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-xl">
                  <Search className="size-5" aria-hidden="true" />
                </span>
                <p className="text-sm font-medium">No matches</p>
                <p className="text-muted-foreground max-w-sm text-sm">
                  No deleted organizations match this search and filters.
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
              <DeletedOrganizationsList
                organizations={visibleDeletedOrganizations}
                restorePending={restorePending}
                restoreError={restoreError}
                onRestore={(organizationId) => void restoreOrganization(organizationId)}
                onPurge={(organization) => setPurgeTarget(organization)}
              />
            )
          ) : aliveTotal === 0 && !filtersActive ? (
            <div className="bg-card flex flex-col items-center gap-2 rounded-xl border px-5 py-12 text-center">
              <span className="bg-indigo-50 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-300 flex size-10 items-center justify-center rounded-xl">
                <Building2 className="size-5" aria-hidden="true" />
              </span>
              <p className="text-sm font-medium">No organizations yet</p>
              <p className="text-muted-foreground max-w-sm text-sm">
                Onboard the first customer above — organization, owner and workspace are created
                together.
              </p>
            </div>
          ) : visibleOrganizations.length === 0 ? (
            <div className="bg-card flex flex-col items-center gap-2 rounded-xl border px-5 py-12 text-center">
              <span className="bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-xl">
                <Search className="size-5" aria-hidden="true" />
              </span>
              <p className="text-sm font-medium">No matches</p>
              <p className="text-muted-foreground max-w-sm text-sm">
                No organizations match this search and filters.
              </p>
              <Button type="button" variant="outline" size="sm" onClick={clearFilters}>
                <X className="size-4" />
                Clear filters
              </Button>
            </div>
          ) : (
            visibleOrganizations.map((organization) => {
              const draft = workspaceDrafts[organization.id] ?? { name: "", ownerUserId: "" };
              const error = workspaceErrors[organization.id];
              // Plan workspace cap: SOFT/HARD block at the limit
              // (server enforces too); SHADOW/no-plan never blocks.
              const workspaceLimitReached =
                organization.workspaceLimit !== null &&
                organization.enforcementMode !== "SHADOW" &&
                organization.workspaceCount >= organization.workspaceLimit;
              return (
                <section
                  key={organization.id}
                  // No overflow-hidden: the owner combobox dropdown must
                  // escape the card bottom. Header band rounds its own top.
                  className="bg-card min-w-0 rounded-xl border"
                  aria-label={`Organization ${organization.name}`}
                >
                  {/* Organization header — the customer. Workspaces nest below. */}
                  <div className="bg-muted/30 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-t-xl border-b px-5 py-4 sm:px-6">
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-300">
                      <Building2 className="size-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-muted-foreground text-[11px] font-semibold tracking-wider uppercase">
                          Organization
                        </span>
                        <Link
                          href="/admin/subscriptions"
                          className={`focus-visible:ring-ring/50 rounded-full px-2 py-0.5 text-xs font-medium outline-none focus-visible:ring-[3px] ${planBadgeClass(organization.planStatus)}`}
                          title="Manage subscription"
                          aria-label={`Plan for ${organization.name}: ${
                            organization.planName
                              ? `${organization.planName}, ${planStatusLabel(organization.planStatus)}`
                              : "no plan assigned"
                          }. Manage subscription`}
                        >
                          {organization.planName
                            ? organization.planStatus
                              ? `${organization.planName} · ${planStatusLabel(organization.planStatus)}`
                              : organization.planName
                            : "No plan assigned"}
                        </Link>
                      </div>
                      <h3 className="mt-0.5 truncate text-base font-semibold tracking-tight">
                        {organization.name}
                      </h3>
                      <p className="text-muted-foreground truncate font-mono text-xs">
                        /{organization.slug}
                      </p>
                    </div>
                    <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                      Customer since {dateLabel(organization.createdAt)}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-destructive hover:bg-destructive/10 hover:text-destructive shrink-0"
                      aria-label={`Delete ${organization.name}`}
                      onClick={() => {
                        setDeleteTarget(organization);
                        setDeletePassword("");
                        setDeleteError(null);
                        setShowDeletePassword(false);
                      }}
                    >
                      <Trash2 className="size-4" />
                      Delete
                    </Button>
                  </div>

                  <div className="flex flex-col gap-4 px-5 py-5 sm:px-6">
                    {/* Workspaces belonging to this organization */}
                    <div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <h4 className="text-sm font-semibold">Workspaces</h4>
                        <span className="bg-muted text-muted-foreground rounded-full px-2 py-0.5 text-xs font-medium tabular-nums">
                          {organization.workspaceCount}
                          {organization.workspaceLimit !== null
                            ? ` / ${organization.workspaceLimit}`
                            : ""}
                        </span>
                        {workspaceLimitReached ? (
                          <Badge variant="warning">
                            {organization.planName ?? "Plan"} workspace limit reached
                          </Badge>
                        ) : null}
                        <span className="text-muted-foreground ml-auto text-xs tabular-nums">
                          {organization.memberCount} member
                          {organization.memberCount === 1 ? "" : "s"} across this organization
                        </span>
                      </div>

                      {organization.workspaceLimit !== null ? (
                        <div className="mt-2.5 flex items-center gap-3">
                          <div
                            className="bg-muted h-1.5 min-w-0 flex-1 overflow-hidden rounded-full"
                            role="progressbar"
                            aria-label={`Workspaces used by ${organization.name}`}
                            aria-valuemin={0}
                            aria-valuemax={organization.workspaceLimit}
                            aria-valuenow={Math.min(
                              organization.workspaceCount,
                              organization.workspaceLimit,
                            )}
                          >
                            <div
                              className={`h-full rounded-full ${
                                workspaceLimitReached ? "bg-amber-500" : "bg-primary"
                              }`}
                              style={{
                                width: `${Math.min(
                                  100,
                                  organization.workspaceLimit > 0
                                    ? (organization.workspaceCount / organization.workspaceLimit) *
                                        100
                                    : 100,
                                )}%`,
                              }}
                            />
                          </div>
                          <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                            {organization.workspaceCount} of {organization.workspaceLimit} plan
                            workspaces
                          </span>
                        </div>
                      ) : null}

                      {organization.workspaces.length === 0 ? (
                        <p className="text-muted-foreground bg-muted/30 mt-2.5 rounded-xl border border-dashed px-3.5 py-4 text-sm">
                          No workspaces yet — add the first one below.
                        </p>
                      ) : (
                        <ul className="bg-muted/30 mt-2.5 divide-y overflow-hidden rounded-xl border">
                          {organization.workspaces.map((workspace) => (
                            <li
                              key={workspace.id}
                              className={`hover:bg-card flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 py-3 transition-colors ${
                                workspace.suspendedAt ? "opacity-60" : ""
                              }`}
                            >
                              <span className="bg-card text-muted-foreground flex size-8 shrink-0 items-center justify-center rounded-lg border">
                                <Layers className="size-4" />
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                  <span className="truncate text-sm font-medium">
                                    {workspace.name}
                                  </span>
                                  {workspace.suspendedAt ? <SuspendedBadge /> : null}
                                </span>
                                <span className="text-muted-foreground block truncate font-mono text-xs">
                                  /{workspace.slug}
                                </span>
                                {workspace.suspendedAt ? (
                                  <span className="text-muted-foreground block truncate text-xs">
                                    Suspended{" "}
                                    {new Date(workspace.suspendedAt).toLocaleDateString("en-GB", {
                                      day: "numeric",
                                      month: "short",
                                      year: "numeric",
                                    })}
                                    {workspace.suspendedByEmail
                                      ? ` by ${workspace.suspendedByEmail}`
                                      : ""}
                                    {workspace.suspensionReason
                                      ? ` — ${workspace.suspensionReason}`
                                      : ""}
                                  </span>
                                ) : null}
                              </span>
                              <span className="text-muted-foreground min-w-0 text-xs">
                                {workspace.owner ? (
                                  <>
                                    Owner{" "}
                                    <span className="text-foreground font-medium">
                                      {workspace.owner.name}
                                    </span>{" "}
                                    <span className="break-all">({workspace.owner.email})</span>
                                  </>
                                ) : (
                                  <Badge variant="warning">No owner</Badge>
                                )}
                              </span>
                              <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                                {workspace.memberCount} member
                                {workspace.memberCount === 1 ? "" : "s"} · {workspace.channelCount}{" "}
                                channel{workspace.channelCount === 1 ? "" : "s"}
                              </span>
                              <WorkspaceAdminActions
                                onChanged={refreshAll}
                                workspace={{
                                  id: workspace.id,
                                  name: workspace.name,
                                  slug: workspace.slug,
                                  suspendedAt: workspace.suspendedAt
                                    ? new Date(workspace.suspendedAt).toISOString()
                                    : null,
                                  suspendedByEmail: workspace.suspendedByEmail,
                                  suspensionReason: workspace.suspensionReason,
                                  owner: workspace.owner,
                                }}
                              />
                            </li>
                          ))}
                        </ul>
                      )}
                      {organization.workspacesTruncated ? (
                        <p className="text-muted-foreground mt-2 text-xs">
                          Showing first {organization.workspaces.length} of{" "}
                          {organization.workspaceCount} workspaces — use the Workspaces page to
                          search all of them.
                        </p>
                      ) : null}
                    </div>

                    <form
                      className="bg-muted/30 flex flex-wrap items-end gap-3 rounded-xl border p-4"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void createWorkspace(organization.id);
                      }}
                    >
                      <div className="w-full">
                        <h4 className="text-sm font-semibold">Add workspace</h4>
                        <p className="text-muted-foreground mt-0.5 text-xs">
                          {workspaceLimitReached
                            ? `The ${organization.planName ?? "current"} plan includes ${organization.workspaceLimit} workspace${organization.workspaceLimit === 1 ? "" : "s"} and ${organization.workspaceCount} ${organization.workspaceCount === 1 ? "is" : "are"} in use. Upgrade the plan or grant a workspaces override to add another.`
                            : `Creates a new workspace under ${organization.name}.${organization.workspaceLimit !== null ? ` ${organization.workspaceCount} of ${organization.workspaceLimit} plan workspaces in use.` : ""}`}
                        </p>
                      </div>
                      <div className="min-w-0 flex-1 basis-48">
                        <Label htmlFor={`ws-name-${organization.id}`}>Workspace name</Label>
                        <Input
                          id={`ws-name-${organization.id}`}
                          className="mt-1.5"
                          value={draft.name}
                          onChange={(e) =>
                            setWorkspaceDrafts((prev) => ({
                              ...prev,
                              [organization.id]: { ...draft, name: e.target.value },
                            }))
                          }
                          placeholder="Workspace name"
                          required
                          minLength={2}
                          maxLength={80}
                        />
                      </div>
                      <div className="min-w-0 flex-1 basis-56">
                        <Label htmlFor={`ws-owner-${organization.id}`}>Owner</Label>
                        <UserPicker
                          id={`ws-owner-${organization.id}`}
                          className="mt-1.5"
                          value={draft.ownerUserId}
                          onChange={(ownerUserId) =>
                            setWorkspaceDrafts((prev) => ({
                              ...prev,
                              [organization.id]: { ...draft, ownerUserId },
                            }))
                          }
                        />
                      </div>
                      <Button
                        type="submit"
                        variant="outline"
                        disabled={workspacePending === organization.id || workspaceLimitReached}
                      >
                        <Plus className="size-4" />
                        {workspacePending === organization.id ? "Creating…" : "Create workspace"}
                      </Button>
                      {error ? (
                        <p
                          className="border-destructive/40 bg-destructive/5 text-destructive flex w-full items-start gap-2 rounded-xl border px-3.5 py-2.5 text-sm"
                          role="alert"
                        >
                          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                          {error}
                        </p>
                      ) : null}
                    </form>
                  </div>
                </section>
              );
            })
          )}
        </div>
      )}

      <PaginationBar
        page={list.page}
        pageCount={list.totalPages}
        onPageChange={setPage}
        summary={
          list.total > 0
            ? `Showing ${(list.page - 1) * ADMIN_PAGE_SIZE + 1}–${Math.min(list.page * ADMIN_PAGE_SIZE, list.total)} of ${list.total} ${isDeletedView ? "deleted " : ""}organizations`
            : undefined
        }
      />

      {!isDeletedView && deletedPreview.items.length > 0 ? (
        <>
          <DeletedOrganizationsList
            organizations={deletedPreview.items}
            restorePending={restorePending}
            restoreError={restoreError}
            onRestore={(organizationId) => void restoreOrganization(organizationId)}
            onPurge={(organization) => setPurgeTarget(organization)}
          />
          {deletedPreview.total > deletedPreview.items.length ? (
            <p className="text-muted-foreground text-xs">
              Showing {deletedPreview.items.length} of {deletedPreview.total} deleted organizations
              —{" "}
              <button
                type="button"
                className="focus-visible:ring-ring/50 rounded-sm font-medium underline underline-offset-2 outline-none focus-visible:ring-[3px]"
                onClick={() => {
                  setStatusFilter("DELETED");
                  setPage(1);
                }}
              >
                view all in the Deleted filter
              </button>
              .
            </p>
          ) : null}
        </>
      ) : null}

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
              This is a soft delete — reversible, with all data kept. Members immediately lose
              access to its {deleteTarget?.workspaceCount} workspace
              {deleteTarget?.workspaceCount === 1 ? "" : "s"}, and its channels stop processing and
              sending messages. Restore it later from the Deleted filter.
              {deleteTarget?.currentAdminIsMember
                ? " You are a member of this organization, so you will lose that workspace access too (the admin console is unaffected)."
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void deleteOrganization();
            }}
            className="flex flex-col gap-3"
          >
            <div>
              <Label htmlFor="delete-org-password">Your password</Label>
              <div className="relative mt-1.5">
                <Input
                  id="delete-org-password"
                  type={showDeletePassword ? "text" : "password"}
                  value={deletePassword}
                  onChange={(e) => setDeletePassword(e.target.value)}
                  placeholder="Enter your account password to confirm"
                  autoComplete="current-password"
                  aria-describedby={
                    deleteError
                      ? "delete-org-password-help delete-org-error"
                      : "delete-org-password-help"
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
              <p id="delete-org-password-help" className="text-muted-foreground mt-1.5 text-xs">
                Confirm with your own account password — nothing is deleted until it checks out.
              </p>
            </div>
            {deleteError ? (
              <p
                id="delete-org-error"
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
                {deletePending ? "Deleting…" : "Delete organization"}
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={purgeTarget !== null}
        onOpenChange={(open) => {
          if (!open && !purgePending) {
            setPurgeTarget(null);
            setPurgePassword("");
            setPurgeError(null);
            setShowPurgePassword(false);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Permanently delete {purgeTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This cannot be undone and there is no restore afterwards. The organization, its
              workspaces, channels, conversations, messages and subscriptions are permanently
              removed from this platform. User accounts remain — only their membership in these
              workspaces goes.
            </AlertDialogDescription>
            <dl className="grid grid-cols-3 gap-3 rounded-xl border bg-red-50/60 px-4 py-3 text-center dark:bg-red-500/5">
              <div>
                <dt className="text-muted-foreground text-[11px] font-semibold tracking-wider uppercase">
                  Workspaces
                </dt>
                <dd className="mt-0.5 text-base font-semibold tabular-nums">
                  {purgeTarget?.workspaceCount}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground text-[11px] font-semibold tracking-wider uppercase">
                  Channels
                </dt>
                <dd className="mt-0.5 text-base font-semibold tabular-nums">
                  {purgeTarget?.channelCount}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground text-[11px] font-semibold tracking-wider uppercase">
                  Conversations
                </dt>
                <dd className="mt-0.5 text-base font-semibold tabular-nums">
                  {purgeTarget?.conversationCount}
                </dd>
              </div>
            </dl>
          </AlertDialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void purgeOrganization();
            }}
            className="flex flex-col gap-3"
          >
            <div>
              <Label htmlFor="purge-org-password">Your password</Label>
              <div className="relative mt-1.5">
                <Input
                  id="purge-org-password"
                  type={showPurgePassword ? "text" : "password"}
                  value={purgePassword}
                  onChange={(e) => setPurgePassword(e.target.value)}
                  placeholder="Enter your account password to confirm"
                  autoComplete="current-password"
                  aria-describedby={
                    purgeError
                      ? "purge-org-password-help purge-org-error"
                      : "purge-org-password-help"
                  }
                  aria-invalid={purgeError ? true : undefined}
                  className="pr-10"
                />
                <button
                  type="button"
                  aria-label={showPurgePassword ? "Hide password" : "Show password"}
                  className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 absolute top-1/2 right-2.5 -translate-y-1/2 rounded-sm outline-none focus-visible:ring-[3px]"
                  onClick={() => setShowPurgePassword((prev) => !prev)}
                >
                  {showPurgePassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
              <p id="purge-org-password-help" className="text-muted-foreground mt-1.5 text-xs">
                Confirm with your own account password — nothing is deleted until it checks out.
              </p>
            </div>
            {purgeError ? (
              <p
                id="purge-org-error"
                className="border-destructive/40 bg-destructive/5 text-destructive flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-sm"
                role="alert"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                {purgeError}
              </p>
            ) : null}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={purgePending}>Cancel</AlertDialogCancel>
              <Button type="submit" variant="destructive" disabled={!purgePassword || purgePending}>
                <Trash2 className="size-4" />
                {purgePending ? "Deleting permanently…" : "Delete permanently"}
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
