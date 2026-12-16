"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  Check,
  CircleAlert,
  Copy,
  Eye,
  EyeOff,
  Layers,
  Minus,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { adminKeys, fetchAdminJson, invalidateAdminQueries } from "@/features/admin/admin-queries";
import { AdminCardsSkeleton } from "@/features/admin/admin-skeletons";
import { adminFetch, formatLimit, formatNpr, planStatusLabel } from "@/features/admin/plan-format";
import {
  entitlementDefinition,
  ENTITLEMENT_REGISTRY,
  FEATURE_KEYS,
  QUANTITY_KEYS,
  type EntitlementKey,
} from "@/lib/entitlements-registry";

export interface AdminPlanRow {
  id: string;
  code: string;
  version: number;
  name: string;
  description: string | null;
  status: string;
  isPublic: boolean;
  sortOrder: number;
  prices: { interval: string; currency: string; amount: number; compareAtAmount: number | null }[];
  entitlements: Record<string, number | boolean | null>;
  subscriberCount: number;
  totalSubscriptionCount: number;
  historyCount: number;
  affectedOrganizationCount: number;
  priceCount: number;
  entitlementCount: number;
}

const selectClass =
  "border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 mt-1.5 h-9 w-full rounded-md border px-3 text-sm shadow-none outline-none focus-visible:ring-[3px]";

function priceLabel(amount: number): string {
  return amount === 0 ? "Free" : formatNpr(amount);
}

function discountPercent(amount: number, compareAt: number | null): number | null {
  if (!compareAt || compareAt <= amount || amount <= 0) return null;
  return Math.round((1 - amount / compareAt) * 100);
}

function EditSection({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="border-t pt-4 first:border-t-0 first:pt-0">
      <h4 className="text-sm font-semibold tracking-tight">{title}</h4>
      <p className="text-muted-foreground mt-0.5 text-xs">{description}</p>
      <div className="mt-3">{children}</div>
    </section>
  );
}

/**
 * Plans: editable in place (entitlement changes apply to current
 * subscribers immediately).
 * Clone-to-new-version remains for staged changes. Delete archives
 * plans with history; zero-history plans hard-delete. Delete
 * permanently (password-gated) removes plan + subscriptions.
 * No plan is
 * protected — Internal included (Jeet, 2026-12-16). Loads client-side via React Query
 * (GET /api/admin/plans); mutations invalidate plans/subscriptions/
 * usage, since limits and prices feed both.
 */
export function PlansManager() {
  const queryClient = useQueryClient();
  const plansQuery = useQuery({
    queryKey: adminKeys.plans,
    queryFn: () =>
      fetchAdminJson<{ plans: AdminPlanRow[] }>("/api/admin/plans", "Could not load plans."),
  });
  const plans = plansQuery.data?.plans ?? [];
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{
    name: string;
    description: string;
    sortOrder: string;
    isPublic: boolean;
    yearAmount: string;
    yearCompareAt: string;
    monthAmount: string;
    monthCompareAt: string;
    values: Record<string, number | boolean | null>;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminPlanRow | null>(null);
  const [permanentTarget, setPermanentTarget] = useState<AdminPlanRow | null>(null);
  const [permanentPassword, setPermanentPassword] = useState("");
  const [showPermanentPassword, setShowPermanentPassword] = useState(false);
  const [permanentError, setPermanentError] = useState<string | null>(null);
  const [permanentPending, setPermanentPending] = useState(false);
  const [createForm, setCreateForm] = useState({ name: "", cloneFromPlanId: "" });

  async function run(action: string, fn: () => Promise<string | null>) {
    setError(null);
    setPending(action);
    const failure = await fn();
    setPending(null);
    if (failure) {
      setError(failure);
      return false;
    }
    void invalidateAdminQueries(queryClient, "plans", "subscriptions", "usage");
    return true;
  }

  async function createPlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ok = await run("create", () =>
      adminFetch("/api/admin/plans", "POST", {
        name: createForm.name,
        cloneFromPlanId: createForm.cloneFromPlanId || undefined,
      }),
    );
    if (ok) setCreateForm({ name: "", cloneFromPlanId: "" });
  }

  function startEdit(plan: AdminPlanRow) {
    setEditingId(plan.id);
    const year = plan.prices.find((p) => p.interval === "YEAR");
    const month = plan.prices.find((p) => p.interval === "MONTH");
    setDraft({
      name: plan.name,
      description: plan.description ?? "",
      sortOrder: String(plan.sortOrder),
      isPublic: plan.isPublic,
      yearAmount: String(year?.amount ?? 0),
      yearCompareAt: year?.compareAtAmount != null ? String(year.compareAtAmount) : "",
      monthAmount: String(month?.amount ?? 0),
      monthCompareAt: month?.compareAtAmount != null ? String(month.compareAtAmount) : "",
      values: { ...plan.entitlements },
    });
  }

  async function saveDraft(plan: AdminPlanRow) {
    if (!draft) return;
    const ok = await run(`save-${plan.id}`, () =>
      adminFetch(`/api/admin/plans/${plan.id}`, "PATCH", {
        name: draft.name,
        description: draft.description.trim() || null,
        sortOrder: Number(draft.sortOrder) || 0,
        isPublic: draft.isPublic,
        prices: [
          {
            interval: "YEAR",
            amount: Number(draft.yearAmount) || 0,
            compareAtAmount: draft.yearCompareAt === "" ? null : Number(draft.yearCompareAt),
          },
          {
            interval: "MONTH",
            amount: Number(draft.monthAmount) || 0,
            compareAtAmount: draft.monthCompareAt === "" ? null : Number(draft.monthCompareAt),
          },
        ],
        entitlements: draft.values,
      }),
    );
    if (ok) {
      setEditingId(null);
      setDraft(null);
    }
  }

  async function deletePlanPermanently() {
    if (!permanentTarget || !permanentPassword) return;
    setPermanentError(null);
    setPermanentPending(true);
    const failure = await adminFetch(
      `/api/admin/plans/${permanentTarget.id}/permanent`,
      "POST",
      { password: permanentPassword },
    );
    setPermanentPending(false);
    if (failure) {
      setPermanentError(failure);
      setPermanentPassword("");
      return;
    }
    setPermanentTarget(null);
    setPermanentPassword("");
    setShowPermanentPassword(false);
    void invalidateAdminQueries(queryClient, "plans", "subscriptions", "usage");
  }

  return (
    <div className="flex flex-col gap-5">
      {error ? (
        <p
          role="alert"
          className="border-destructive/40 bg-destructive/5 text-destructive flex items-start gap-2 rounded-xl border px-4 py-3 text-sm"
        >
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {error}
        </p>
      ) : null}

      <Card className="gap-4 rounded-xl py-5">
        <CardHeader className="px-5">
          <CardTitle className="text-sm">Create draft plan</CardTitle>
          <CardDescription className="text-xs">
            Clone an existing plan to start from its prices and limits, or start blank. Drafts are
            not assignable until published.
          </CardDescription>
        </CardHeader>
        <CardContent className="px-5">
          <form onSubmit={createPlan} className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
            <div className="min-w-0">
              <Label htmlFor="plan-name">Name</Label>
              <Input
                id="plan-name"
                className="mt-1.5 shadow-none"
                placeholder="e.g. Starter"
                value={createForm.name}
                onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })}
                required
              />
            </div>
            <div className="min-w-0">
              <Label htmlFor="plan-clone">Clone from</Label>
              <select
                id="plan-clone"
                className={selectClass}
                value={createForm.cloneFromPlanId}
                onChange={(e) => setCreateForm({ ...createForm, cloneFromPlanId: e.target.value })}
              >
                <option value="">Blank (standard limits)</option>
                {plans.map((plan) => (
                  <option key={plan.id} value={plan.id}>
                    {plan.name} (v{plan.version}, {planStatusLabel(plan.status).toLowerCase()})
                  </option>
                ))}
              </select>
            </div>
            <Button type="submit" className="shadow-none" disabled={pending === "create"}>
              <Plus className="size-4" /> {pending === "create" ? "Creating…" : "Create draft"}
            </Button>
          </form>
        </CardContent>
      </Card>

      {plansQuery.isPending ? (
        <AdminCardsSkeleton />
      ) : plansQuery.isError ? (
        <div className="bg-card flex flex-col items-center gap-3 rounded-xl border px-4 py-10 text-center">
          <CircleAlert className="text-destructive size-5" aria-hidden />
          <p className="text-destructive text-sm" role="alert">
            {plansQuery.error instanceof Error ? plansQuery.error.message : "Could not load plans."}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shadow-none"
            onClick={() => void plansQuery.refetch()}
          >
            Retry
          </Button>
        </div>
      ) : plans.length === 0 ? (
        <div className="bg-card flex flex-col items-center gap-2 rounded-xl border px-4 py-10 text-center">
          <Layers className="text-muted-foreground size-5" aria-hidden />
          <p className="text-sm font-medium">No plans yet</p>
          <p className="text-muted-foreground max-w-sm text-sm">
            Create a draft plan above, set its prices and limits, then publish it to assign it to
            organizations.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-1 shadow-none"
            onClick={() => document.getElementById("plan-name")?.focus()}
          >
            Name a new plan
          </Button>
        </div>
      ) : (
        <>
          {plans.filter((plan) => plan.status !== "ARCHIVED").map((plan) => renderPlan(plan))}
          {plans.some((plan) => plan.status === "ARCHIVED") ? (
            <>
              <div className="mt-1">
                <h3 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
                  <Archive className="text-muted-foreground size-4" aria-hidden /> Archived plans
                  <Badge variant="muted">
                    {plans.filter((plan) => plan.status === "ARCHIVED").length}
                  </Badge>
                </h3>
                <p className="text-muted-foreground mt-0.5 text-xs">
                  Hidden from new assignments. Existing subscribers keep working.
                </p>
              </div>
              {plans.filter((plan) => plan.status === "ARCHIVED").map((plan) => renderPlan(plan))}
            </>
          ) : null}
        </>
      )}

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleteTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget && deleteTarget.historyCount > 0
                ? `This plan has subscription history (${deleteTarget.totalSubscriptionCount} subscription${deleteTarget.totalSubscriptionCount === 1 ? "" : "s"}), so Delete will archive it instead: hidden from new assignments, while existing subscribers keep working on it. You can unarchive it later.`
                : "This plan has no subscriptions, so it will be permanently deleted with its prices and limits. This cannot be undone."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={!deleteTarget || pending === `delete-${deleteTarget.id}`}
              onClick={(event) => {
                event.preventDefault();
                if (!deleteTarget) return;
                const target = deleteTarget;
                void run(`delete-${target.id}`, () =>
                  adminFetch(`/api/admin/plans/${target.id}`, "DELETE"),
                ).then((ok) => {
                  if (ok) setDeleteTarget(null);
                });
              }}
            >
              {deleteTarget && deleteTarget.historyCount > 0 ? "Archive plan" : "Delete plan"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={permanentTarget !== null}
        onOpenChange={(open) => {
          if (!open && !permanentPending) {
            setPermanentTarget(null);
            setPermanentPassword("");
            setPermanentError(null);
            setShowPermanentPassword(false);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Permanently delete {permanentTarget?.name} v{permanentTarget?.version}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This cannot be undone. The plan and every subscription on it are removed.
              Affected organizations become no-plan: never blocked, but they lose this
              plan&apos;s limits and features. Organization overrides are kept.
            </AlertDialogDescription>
            <dl className="grid grid-cols-2 gap-3 rounded-xl border bg-red-50/60 px-4 py-3 text-center sm:grid-cols-4 dark:bg-red-500/5">
              <div>
                <dt className="text-muted-foreground text-[11px] font-semibold tracking-wider uppercase">
                  Subscriptions
                </dt>
                <dd className="mt-0.5 text-base font-semibold tabular-nums">
                  {permanentTarget?.totalSubscriptionCount}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground text-[11px] font-semibold tracking-wider uppercase">
                  Organizations
                </dt>
                <dd className="mt-0.5 text-base font-semibold tabular-nums">
                  {permanentTarget?.affectedOrganizationCount}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground text-[11px] font-semibold tracking-wider uppercase">
                  Prices
                </dt>
                <dd className="mt-0.5 text-base font-semibold tabular-nums">
                  {permanentTarget?.priceCount}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground text-[11px] font-semibold tracking-wider uppercase">
                  Limits/features
                </dt>
                <dd className="mt-0.5 text-base font-semibold tabular-nums">
                  {permanentTarget?.entitlementCount}
                </dd>
              </div>
            </dl>
          </AlertDialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void deletePlanPermanently();
            }}
            className="flex flex-col gap-3"
          >
            <div>
              <Label htmlFor="permanent-plan-password">Your password</Label>
              <div className="relative mt-1.5">
                <Input
                  id="permanent-plan-password"
                  type={showPermanentPassword ? "text" : "password"}
                  value={permanentPassword}
                  onChange={(e) => setPermanentPassword(e.target.value)}
                  placeholder="Enter your account password to confirm"
                  autoComplete="current-password"
                  aria-describedby={
                    permanentError
                      ? "permanent-plan-password-help permanent-plan-error"
                      : "permanent-plan-password-help"
                  }
                  aria-invalid={permanentError ? true : undefined}
                  className="pr-10 shadow-none"
                />
                <button
                  type="button"
                  aria-label={showPermanentPassword ? "Hide password" : "Show password"}
                  className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 absolute top-1/2 right-2.5 -translate-y-1/2 rounded-sm outline-none focus-visible:ring-[3px]"
                  onClick={() => setShowPermanentPassword((prev) => !prev)}
                >
                  {showPermanentPassword ? (
                    <EyeOff className="size-4" />
                  ) : (
                    <Eye className="size-4" />
                  )}
                </button>
              </div>
              <p id="permanent-plan-password-help" className="text-muted-foreground mt-1.5 text-xs">
                Confirm with your own account password — nothing is deleted until it checks out.
              </p>
            </div>
            {permanentError ? (
              <p
                id="permanent-plan-error"
                className="border-destructive/40 bg-destructive/5 text-destructive flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-sm"
                role="alert"
              >
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                {permanentError}
              </p>
            ) : null}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={permanentPending}>Cancel</AlertDialogCancel>
              <Button
                type="submit"
                variant="destructive"
                className="shadow-none"
                disabled={!permanentPassword || permanentPending}
              >
                <Trash2 className="size-4" />
                {permanentPending ? "Deleting permanently…" : "Delete permanently"}
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );

  function renderPlan(plan: AdminPlanRow) {
    const year = plan.prices.find((p) => p.interval === "YEAR");
    const month = plan.prices.find((p) => p.interval === "MONTH");
    const editing = editingId === plan.id && draft;
    const yearDiscount = year ? discountPercent(year.amount, year.compareAtAmount) : null;
    const monthDiscount = month ? discountPercent(month.amount, month.compareAtAmount) : null;
    return (
      <Card key={plan.id} className="gap-4 rounded-xl py-5">
        <CardHeader className="px-5">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-base tracking-tight">
              {plan.name}{" "}
              <span className="text-muted-foreground text-xs font-normal">v{plan.version}</span>
            </CardTitle>
            <Badge
              variant={
                plan.status === "PUBLISHED"
                  ? "success"
                  : plan.status === "DRAFT"
                    ? "warning"
                    : "muted"
              }
            >
              {planStatusLabel(plan.status)}
            </Badge>
            {!plan.isPublic ? <Badge variant="outline">Internal only</Badge> : null}
            <span className="text-muted-foreground ml-auto text-xs tabular-nums">
              {plan.subscriberCount} subscriber{plan.subscriberCount === 1 ? "" : "s"}
            </span>
          </div>
          {plan.description ? (
            <CardDescription className="text-xs">{plan.description}</CardDescription>
          ) : null}
        </CardHeader>
        <CardContent className="flex flex-col gap-4 px-5">
          {!editing ? (
            <>
              <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
                {year ? (
                  <p className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-xl font-semibold tracking-tight tabular-nums">
                      {priceLabel(year.amount)}
                    </span>
                    <span className="text-muted-foreground text-sm">/ year</span>
                    {year.compareAtAmount ? (
                      <span className="text-muted-foreground text-sm tabular-nums line-through">
                        {formatNpr(year.compareAtAmount)}
                      </span>
                    ) : null}
                    {yearDiscount ? <Badge variant="warning">Save {yearDiscount}%</Badge> : null}
                  </p>
                ) : null}
                {month ? (
                  <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                    <span className="font-medium tabular-nums">{priceLabel(month.amount)}</span>
                    <span className="text-muted-foreground">/ month</span>
                    {month.compareAtAmount ? (
                      <span className="text-muted-foreground tabular-nums line-through">
                        {formatNpr(month.compareAtAmount)}
                      </span>
                    ) : null}
                    {monthDiscount ? <Badge variant="warning">Save {monthDiscount}%</Badge> : null}
                  </p>
                ) : null}
              </div>
              <div className="border-t pt-4">
                <h4 className="text-muted-foreground text-[11px] font-semibold tracking-wide uppercase">
                  Limits
                </h4>
                <dl className="mt-2.5 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
                  {QUANTITY_KEYS.map((key) => {
                    const value = plan.entitlements[key] ?? null;
                    return (
                      <div key={key} className="flex items-baseline justify-between gap-3">
                        <dt className="text-muted-foreground min-w-0">
                          {ENTITLEMENT_REGISTRY[key].label}
                        </dt>
                        <dd
                          className={
                            value === null
                              ? "text-primary shrink-0 font-medium"
                              : "shrink-0 font-medium tabular-nums"
                          }
                        >
                          {formatLimit(key, value)}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              </div>
              <div>
                <h4 className="text-muted-foreground text-[11px] font-semibold tracking-wide uppercase">
                  Features
                </h4>
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {FEATURE_KEYS.map((key) => (
                    <Badge
                      key={key}
                      variant={plan.entitlements[key] ? "info" : "muted"}
                      title={ENTITLEMENT_REGISTRY[key].description}
                    >
                      {plan.entitlements[key] ? <Check aria-hidden /> : <Minus aria-hidden />}
                      {ENTITLEMENT_REGISTRY[key].label}
                      {plan.entitlements[key] ? "" : " — off"}
                    </Badge>
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap gap-2 border-t pt-4">
                <Button
                  variant="outline"
                  size="sm"
                  className="shadow-none"
                  onClick={() => startEdit(plan)}
                >
                  <Pencil className="size-3.5" /> Edit
                </Button>
                {plan.status === "DRAFT" ? (
                  <Button
                    size="sm"
                    className="shadow-none"
                    disabled={pending === `publish-${plan.id}`}
                    onClick={() =>
                      run(`publish-${plan.id}`, () =>
                        adminFetch(`/api/admin/plans/${plan.id}/status`, "POST", {
                          status: "PUBLISHED",
                        }),
                      )
                    }
                  >
                    {pending === `publish-${plan.id}` ? "Publishing…" : "Publish"}
                  </Button>
                ) : null}
                <Button
                  variant="outline"
                  size="sm"
                  className="shadow-none"
                  disabled={pending === `clone-${plan.id}`}
                  onClick={() =>
                    run(`clone-${plan.id}`, () =>
                      adminFetch("/api/admin/plans", "POST", {
                        name: plan.name,
                        isPublic: plan.isPublic,
                        sortOrder: plan.sortOrder,
                        cloneFromPlanId: plan.id,
                      }),
                    )
                  }
                >
                  <Copy className="size-3.5" /> Clone to new version
                </Button>
                {plan.status !== "ARCHIVED" ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={pending === `archive-${plan.id}`}
                    onClick={() =>
                      run(`archive-${plan.id}`, () =>
                        adminFetch(`/api/admin/plans/${plan.id}/status`, "POST", {
                          status: "ARCHIVED",
                        }),
                      )
                    }
                  >
                    <Archive className="size-3.5" /> Archive
                  </Button>
                ) : null}
                {plan.status === "ARCHIVED" ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="shadow-none"
                    disabled={pending === `unarchive-${plan.id}`}
                    onClick={() =>
                      run(`unarchive-${plan.id}`, () =>
                        adminFetch(`/api/admin/plans/${plan.id}/status`, "POST", {
                          status: "PUBLISHED",
                        }),
                      )
                    }
                  >
                    <ArchiveRestore className="size-3.5" /> Unarchive
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:text-destructive ml-auto"
                  onClick={() => setDeleteTarget(plan)}
                >
                  <Trash2 className="size-3.5" /> Delete
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:text-destructive"
                  onClick={() => {
                    setPermanentError(null);
                    setPermanentPassword("");
                    setPermanentTarget(plan);
                  }}
                >
                  <Trash2 className="size-3.5" /> Delete permanently
                </Button>
              </div>
            </>
          ) : (
            <>
              {plan.subscriberCount > 0 ? (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                  {plan.subscriberCount} organization
                  {plan.subscriberCount === 1 ? " is" : "s are"} on this plan. Limit/feature changes
                  apply to them immediately — already-paid periods do not change.
                </p>
              ) : null}
              <EditSection title="Basics" description="Name, visibility, and display order.">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <Label htmlFor={`edit-name-${plan.id}`}>Name</Label>
                    <Input
                      id={`edit-name-${plan.id}`}
                      className="mt-1.5 shadow-none"
                      value={draft.name}
                      aria-invalid={draft.name.trim() === "" || undefined}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    />
                    {draft.name.trim() === "" ? (
                      <p className="text-destructive mt-1.5 text-xs" role="alert">
                        Give the plan a name.
                      </p>
                    ) : null}
                  </div>
                  <div className="min-w-0">
                    <Label htmlFor={`edit-description-${plan.id}`}>Description</Label>
                    <Input
                      id={`edit-description-${plan.id}`}
                      className="mt-1.5 shadow-none"
                      value={draft.description}
                      maxLength={300}
                      placeholder="Shown with the plan"
                      onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                    />
                  </div>
                  <div className="min-w-0">
                    <Label htmlFor={`edit-sort-${plan.id}`}>Sort order</Label>
                    <Input
                      id={`edit-sort-${plan.id}`}
                      className="mt-1.5 shadow-none tabular-nums"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={1000}
                      value={draft.sortOrder}
                      onChange={(e) => setDraft({ ...draft, sortOrder: e.target.value })}
                    />
                  </div>
                  <div className="flex items-end pb-1">
                    <label className="flex items-center gap-2.5 text-sm">
                      <Switch
                        checked={draft.isPublic}
                        aria-label="Public plan"
                        onCheckedChange={(checked) => setDraft({ ...draft, isPublic: checked })}
                      />
                      <span>
                        Public plan
                        <span className="text-muted-foreground block text-xs">
                          Off = internal only
                        </span>
                      </span>
                    </label>
                  </div>
                </div>
              </EditSection>
              <EditSection
                title="Pricing"
                description="Prices in rupees. Compare-at is optional and shown struck through next to the price."
              >
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="min-w-0">
                    <Label htmlFor={`edit-year-${plan.id}`}>Yearly price (Rs)</Label>
                    <Input
                      id={`edit-year-${plan.id}`}
                      className="mt-1.5 shadow-none tabular-nums"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      value={draft.yearAmount}
                      onChange={(e) => setDraft({ ...draft, yearAmount: e.target.value })}
                    />
                  </div>
                  <div className="min-w-0">
                    <Label htmlFor={`edit-month-${plan.id}`}>Monthly (Rs)</Label>
                    <Input
                      id={`edit-month-${plan.id}`}
                      className="mt-1.5 shadow-none tabular-nums"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      value={draft.monthAmount}
                      onChange={(e) => setDraft({ ...draft, monthAmount: e.target.value })}
                    />
                  </div>
                  <div className="min-w-0">
                    <Label htmlFor={`edit-year-compare-${plan.id}`}>Yearly compare-at (Rs)</Label>
                    <Input
                      id={`edit-year-compare-${plan.id}`}
                      className="mt-1.5 shadow-none tabular-nums"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      placeholder="Optional"
                      value={draft.yearCompareAt}
                      onChange={(e) => setDraft({ ...draft, yearCompareAt: e.target.value })}
                    />
                  </div>
                  <div className="min-w-0">
                    <Label htmlFor={`edit-month-compare-${plan.id}`}>Monthly compare-at (Rs)</Label>
                    <Input
                      id={`edit-month-compare-${plan.id}`}
                      className="mt-1.5 shadow-none tabular-nums"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      placeholder="Optional"
                      value={draft.monthCompareAt}
                      onChange={(e) => setDraft({ ...draft, monthCompareAt: e.target.value })}
                    />
                  </div>
                </div>
              </EditSection>
              <EditSection
                title="Limits"
                description="Maximums per organization. Turn on Unlimited to remove a cap."
              >
                <div className="grid gap-x-8 gap-y-3 md:grid-cols-2">
                  {QUANTITY_KEYS.map((key: EntitlementKey) => {
                    const value = draft.values[key];
                    const unlimited = value === null;
                    // Knowledge storage is entered in MB; stored as bytes.
                    const isBytes = entitlementDefinition(key).unit === "bytes";
                    const displayValue =
                      typeof value === "number" && isBytes ? value / 1024 ** 2 : value;
                    return (
                      <div key={key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                        <div className="min-w-36 flex-1">
                          <Label htmlFor={`q-${plan.id}-${key}`}>
                            {ENTITLEMENT_REGISTRY[key].label}
                            {isBytes ? " (MB)" : ""}
                          </Label>
                          <p className="text-muted-foreground mt-0.5 text-xs">
                            {ENTITLEMENT_REGISTRY[key].description}
                          </p>
                        </div>
                        <Input
                          id={`q-${plan.id}-${key}`}
                          className="w-32 shadow-none tabular-nums"
                          type="number"
                          inputMode="numeric"
                          min={0}
                          disabled={unlimited}
                          value={unlimited ? "" : String(displayValue ?? 0)}
                          placeholder={unlimited ? "Unlimited" : undefined}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              values: {
                                ...draft.values,
                                [key]:
                                  (Number(e.target.value) || 0) * (isBytes ? 1024 ** 2 : 1),
                              },
                            })
                          }
                        />
                        <label className="flex items-center gap-1.5 text-xs">
                          <Switch
                            checked={unlimited}
                            aria-label={`${ENTITLEMENT_REGISTRY[key].label} unlimited`}
                            onCheckedChange={(checked) =>
                              setDraft({
                                ...draft,
                                values: { ...draft.values, [key]: checked ? null : 0 },
                              })
                            }
                          />
                          Unlimited
                        </label>
                      </div>
                    );
                  })}
                </div>
              </EditSection>
              <EditSection title="Features" description="Capabilities included with this plan.">
                <div className="grid gap-2 md:grid-cols-2">
                  {FEATURE_KEYS.map((key: EntitlementKey) => (
                    <div
                      key={key}
                      className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium">{ENTITLEMENT_REGISTRY[key].label}</p>
                        <p className="text-muted-foreground mt-0.5 text-xs">
                          {ENTITLEMENT_REGISTRY[key].description}
                        </p>
                      </div>
                      <Switch
                        checked={Boolean(draft.values[key])}
                        aria-label={ENTITLEMENT_REGISTRY[key].label}
                        onCheckedChange={(checked) =>
                          setDraft({ ...draft, values: { ...draft.values, [key]: checked } })
                        }
                      />
                    </div>
                  ))}
                </div>
              </EditSection>
              <div className="flex flex-wrap gap-2 border-t pt-4">
                <Button
                  size="sm"
                  className="shadow-none"
                  disabled={pending === `save-${plan.id}` || draft.name.trim() === ""}
                  onClick={() => saveDraft(plan)}
                >
                  {pending === `save-${plan.id}` ? "Saving…" : "Save changes"}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setEditingId(null);
                    setDraft(null);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    );
  }
}
