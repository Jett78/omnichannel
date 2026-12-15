"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, Copy, Pencil, Plus, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";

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
import { adminFetch, formatLimit, formatNpr } from "@/features/admin/plan-format";
import {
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
  trialDays: number;
  isPublic: boolean;
  sortOrder: number;
  prices: { interval: string; currency: string; amount: number; compareAtAmount: number | null }[];
  entitlements: Record<string, number | boolean | null>;
  subscriberCount: number;
  totalSubscriptionCount: number;
  historyCount: number;
}

const selectClass = "border-input bg-background mt-1.5 h-9 w-full rounded-md border px-3 text-sm";

/**
 * Plans: editable in place (entitlement changes apply to current
 * subscribers immediately; price changes from the next invoice).
 * Clone-to-new-version remains for staged changes. Delete archives
 * plans with history; zero-history plans hard-delete. Internal is
 * protected from archive/delete. Loads client-side via React Query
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
    trialDays: string;
    sortOrder: string;
    isPublic: boolean;
    yearAmount: string;
    yearCompareAt: string;
    monthAmount: string;
    monthCompareAt: string;
    values: Record<string, number | boolean | null>;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminPlanRow | null>(null);
  const [createForm, setCreateForm] = useState({ code: "", name: "", cloneFromPlanId: "" });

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
        code: createForm.code,
        name: createForm.name,
        cloneFromPlanId: createForm.cloneFromPlanId || undefined,
      }),
    );
    if (ok) setCreateForm({ code: "", name: "", cloneFromPlanId: "" });
  }

  function startEdit(plan: AdminPlanRow) {
    setEditingId(plan.id);
    const year = plan.prices.find((p) => p.interval === "YEAR");
    const month = plan.prices.find((p) => p.interval === "MONTH");
    setDraft({
      name: plan.name,
      description: plan.description ?? "",
      trialDays: String(plan.trialDays),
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
        trialDays: Number(draft.trialDays) || 0,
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

  return (
    <div className="flex flex-col gap-6">
      {error ? (
        <p className="border-destructive/40 bg-destructive/5 text-destructive rounded-lg border px-4 py-3 text-sm">
          {error}
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Create draft plan</CardTitle>
          <CardDescription>
            Clone an existing plan to start from its prices and limits, or start blank. Plans can
            also be edited in place below.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={createPlan} className="flex flex-wrap items-end gap-3">
            <div className="min-w-40 flex-1">
              <Label htmlFor="plan-code">Code</Label>
              <Input
                id="plan-code"
                className="mt-1.5"
                placeholder="starter"
                value={createForm.code}
                onChange={(e) => setCreateForm({ ...createForm, code: e.target.value })}
                required
              />
            </div>
            <div className="min-w-40 flex-1">
              <Label htmlFor="plan-name">Name</Label>
              <Input
                id="plan-name"
                className="mt-1.5"
                placeholder="Starter"
                value={createForm.name}
                onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })}
                required
              />
            </div>
            <div className="min-w-56 flex-1">
              <Label htmlFor="plan-clone">Clone from</Label>
              <select
                id="plan-clone"
                className={selectClass}
                value={createForm.cloneFromPlanId}
                onChange={(e) => setCreateForm({ ...createForm, cloneFromPlanId: e.target.value })}
              >
                <option value="">Blank (registry defaults)</option>
                {plans.map((plan) => (
                  <option key={plan.id} value={plan.id}>
                    {plan.name} ({plan.code} v{plan.version}, {plan.status.toLowerCase()})
                  </option>
                ))}
              </select>
            </div>
            <Button type="submit" disabled={pending === "create"}>
              <Plus className="size-4" /> Create draft
            </Button>
          </form>
        </CardContent>
      </Card>

      {plansQuery.isPending ? (
        <AdminCardsSkeleton />
      ) : plansQuery.isError ? (
        <div className="bg-card flex flex-col items-center gap-3 rounded-2xl border px-4 py-10 text-center">
          <p className="text-destructive text-sm" role="alert">
            {plansQuery.error instanceof Error ? plansQuery.error.message : "Could not load plans."}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void plansQuery.refetch()}
          >
            Retry
          </Button>
        </div>
      ) : (
        <>
          {plans.filter((plan) => plan.status !== "ARCHIVED").map((plan) => renderPlan(plan))}
          {plans.some((plan) => plan.status === "ARCHIVED") ? (
            <>
              <h3 className="text-muted-foreground flex items-center gap-2 text-sm font-semibold">
                <Archive className="size-4" /> Archived plans
                <span className="text-xs font-normal">
                  — hidden from assignment, existing subscribers keep working
                </span>
              </h3>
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
                ? `This plan has subscription/billing history (${deleteTarget.totalSubscriptionCount} subscription${deleteTarget.totalSubscriptionCount === 1 ? "" : "s"}), so it cannot be permanently deleted. It will be archived instead: hidden from new assignments, while existing subscribers keep working on it. You can unarchive it later.`
                : "This plan has no subscriptions or billing history, so it will be permanently deleted with its prices and limits. This cannot be undone."}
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
    </div>
  );

  function renderPlan(plan: AdminPlanRow) {
    const year = plan.prices.find((p) => p.interval === "YEAR");
    const month = plan.prices.find((p) => p.interval === "MONTH");
    const editing = editingId === plan.id && draft;
    return (
      <Card key={plan.id}>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>
              {plan.name}{" "}
              <span className="text-muted-foreground text-sm font-normal">
                {plan.code} v{plan.version}
              </span>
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
              {plan.status}
            </Badge>
            {!plan.isPublic ? <Badge variant="outline">Internal</Badge> : null}
            <span className="text-muted-foreground ml-auto text-sm">
              {year ? `${formatNpr(year.amount)}/year` : ""}
              {month ? ` · ${formatNpr(month.amount)}/month` : ""}
              {plan.trialDays > 0 ? ` · ${plan.trialDays}-day trial` : ""} · {plan.subscriberCount}{" "}
              subscriber{plan.subscriberCount === 1 ? "" : "s"}
            </span>
          </div>
          {plan.description ? <CardDescription>{plan.description}</CardDescription> : null}
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {!editing ? (
            <>
              <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm md:grid-cols-3">
                {QUANTITY_KEYS.map((key) => (
                  <div key={key} className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">{ENTITLEMENT_REGISTRY[key].label}</dt>
                    <dd className="font-medium">
                      {formatLimit(key, plan.entitlements[key] ?? null)}
                    </dd>
                  </div>
                ))}
              </dl>
              <div className="flex flex-wrap gap-1.5">
                {FEATURE_KEYS.map((key) => (
                  <Badge
                    key={key}
                    variant={plan.entitlements[key] ? "info" : "muted"}
                    title={ENTITLEMENT_REGISTRY[key].description}
                  >
                    {ENTITLEMENT_REGISTRY[key].label}
                    {plan.entitlements[key] ? "" : " — off"}
                  </Badge>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => startEdit(plan)}>
                  <Pencil className="size-3.5" /> Edit
                </Button>
                {plan.status === "DRAFT" ? (
                  <Button
                    size="sm"
                    disabled={pending === `publish-${plan.id}`}
                    onClick={() =>
                      run(`publish-${plan.id}`, () =>
                        adminFetch(`/api/admin/plans/${plan.id}/status`, "POST", {
                          status: "PUBLISHED",
                        }),
                      )
                    }
                  >
                    Publish
                  </Button>
                ) : null}
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pending === `clone-${plan.id}`}
                  onClick={() =>
                    run(`clone-${plan.id}`, () =>
                      adminFetch("/api/admin/plans", "POST", {
                        code: plan.code,
                        name: plan.name,
                        trialDays: plan.trialDays,
                        isPublic: plan.isPublic,
                        sortOrder: plan.sortOrder,
                        cloneFromPlanId: plan.id,
                      }),
                    )
                  }
                >
                  <Copy className="size-3.5" /> Clone to new version
                </Button>
                {plan.code !== "internal" && plan.status !== "ARCHIVED" ? (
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
                {plan.code !== "internal" ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    onClick={() => setDeleteTarget(plan)}
                  >
                    <Trash2 className="size-3.5" /> Delete
                  </Button>
                ) : null}
              </div>
            </>
          ) : (
            <>
              {plan.subscriberCount > 0 ? (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                  {plan.subscriberCount} organization
                  {plan.subscriberCount === 1 ? " is" : "s are"} on this plan. Limit/feature changes
                  apply to them immediately; price changes apply from their next invoice —
                  already-paid periods do not change.
                </p>
              ) : null}
              <div className="flex flex-wrap gap-3">
                <div className="min-w-40 flex-1">
                  <Label htmlFor={`edit-name-${plan.id}`}>Name</Label>
                  <Input
                    id={`edit-name-${plan.id}`}
                    className="mt-1.5"
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                </div>
                <div className="min-w-56 flex-[2]">
                  <Label htmlFor={`edit-description-${plan.id}`}>Description</Label>
                  <Input
                    id={`edit-description-${plan.id}`}
                    className="mt-1.5"
                    value={draft.description}
                    maxLength={300}
                    placeholder="Shown with the plan"
                    onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                  />
                </div>
                <div className="w-32">
                  <Label htmlFor={`edit-trial-${plan.id}`}>Trial days</Label>
                  <Input
                    id={`edit-trial-${plan.id}`}
                    className="mt-1.5"
                    type="number"
                    min={0}
                    max={90}
                    value={draft.trialDays}
                    onChange={(e) => setDraft({ ...draft, trialDays: e.target.value })}
                  />
                </div>
                <div className="w-40">
                  <Label htmlFor={`edit-year-${plan.id}`}>Yearly (Rs)</Label>
                  <Input
                    id={`edit-year-${plan.id}`}
                    className="mt-1.5"
                    type="number"
                    min={0}
                    value={draft.yearAmount}
                    onChange={(e) => setDraft({ ...draft, yearAmount: e.target.value })}
                  />
                </div>
                <div className="w-40">
                  <Label htmlFor={`edit-month-${plan.id}`}>Monthly (Rs)</Label>
                  <Input
                    id={`edit-month-${plan.id}`}
                    className="mt-1.5"
                    type="number"
                    min={0}
                    value={draft.monthAmount}
                    onChange={(e) => setDraft({ ...draft, monthAmount: e.target.value })}
                  />
                </div>
                <div className="w-40">
                  <Label htmlFor={`edit-year-compare-${plan.id}`}>Yearly compare-at (Rs)</Label>
                  <Input
                    id={`edit-year-compare-${plan.id}`}
                    className="mt-1.5"
                    type="number"
                    min={0}
                    placeholder="Optional"
                    value={draft.yearCompareAt}
                    onChange={(e) => setDraft({ ...draft, yearCompareAt: e.target.value })}
                  />
                </div>
                <div className="w-40">
                  <Label htmlFor={`edit-month-compare-${plan.id}`}>Monthly compare-at (Rs)</Label>
                  <Input
                    id={`edit-month-compare-${plan.id}`}
                    className="mt-1.5"
                    type="number"
                    min={0}
                    placeholder="Optional"
                    value={draft.monthCompareAt}
                    onChange={(e) => setDraft({ ...draft, monthCompareAt: e.target.value })}
                  />
                </div>
                <div className="w-28">
                  <Label htmlFor={`edit-sort-${plan.id}`}>Sort order</Label>
                  <Input
                    id={`edit-sort-${plan.id}`}
                    className="mt-1.5"
                    type="number"
                    min={0}
                    max={1000}
                    value={draft.sortOrder}
                    onChange={(e) => setDraft({ ...draft, sortOrder: e.target.value })}
                  />
                </div>
                <label className="flex items-center gap-2.5 self-end pb-2 text-sm">
                  <Switch
                    checked={draft.isPublic}
                    onCheckedChange={(checked) => setDraft({ ...draft, isPublic: checked })}
                  />
                  Public plan
                </label>
              </div>
              <div className="grid gap-x-6 gap-y-3 md:grid-cols-2">
                {QUANTITY_KEYS.map((key: EntitlementKey) => {
                  const value = draft.values[key];
                  const unlimited = value === null;
                  return (
                    <div key={key} className="flex items-center gap-3">
                      <Label className="min-w-0 flex-1" htmlFor={`q-${plan.id}-${key}`}>
                        {ENTITLEMENT_REGISTRY[key].label}
                      </Label>
                      <Input
                        id={`q-${plan.id}-${key}`}
                        className="w-36"
                        type="number"
                        min={0}
                        disabled={unlimited}
                        value={unlimited ? "" : String(value ?? 0)}
                        placeholder={unlimited ? "Unlimited" : undefined}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            values: { ...draft.values, [key]: Number(e.target.value) || 0 },
                          })
                        }
                      />
                      <label className="flex items-center gap-1.5 text-xs">
                        <Switch
                          checked={unlimited}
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
              <div className="grid gap-x-6 gap-y-2 md:grid-cols-2">
                {FEATURE_KEYS.map((key: EntitlementKey) => (
                  <label key={key} className="flex items-center gap-2.5 text-sm">
                    <Switch
                      checked={Boolean(draft.values[key])}
                      onCheckedChange={(checked) =>
                        setDraft({ ...draft, values: { ...draft.values, [key]: checked } })
                      }
                    />
                    {ENTITLEMENT_REGISTRY[key].label}
                  </label>
                ))}
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  disabled={pending === `save-${plan.id}`}
                  onClick={() => saveDraft(plan)}
                >
                  Save changes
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
